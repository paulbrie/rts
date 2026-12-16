use crate::commander::apply_commander_nn;
use crate::math::{clamp_world, lerp, terrain_slope_pitch, turn_toward, wrap_angle};
use crate::nn::apply_attack_heli_nn;
use crate::state::*;


const TANK_TURRET_RATE: f32 = 40.0_f32.to_radians();
const ARTILLERY_PAUSE: u16 = (5.0 / DT + 0.5) as u16;
const HELI_MISSILE: u8 = 6;

#[derive(Clone,Copy,PartialEq)]
enum Shot { Primary, Followup, Missile }

impl World {
    pub fn start_leg(&mut self, i:usize, (order,x,z):(OrderKind,f32,f32)) {
        self.zone_assignment[i] = u8::MAX;
        self.manual_path[i]=true;
        self.routes[i]=Default::default();
        self.units.order[i]=order;
        self.units.order_x[i]=x;
        self.units.order_z[i]=z;
        self.units.target_id[i]=-1;
        self.preview_route(i);
    }

    fn finish_leg(&mut self, i:usize) {
        if let Some(next)=self.waypoints[i].pop_front() {
            self.start_leg(i,next);
        } else {
            self.units.order[i]=OrderKind::Idle;
            self.manual_path[i]=false;
        }
    }

    pub fn preview_route(&mut self, i: usize) {
        let kind = self.units.kind[i];
        if kind.is_air() { return; }
        let pos = (self.units.x[i],self.units.z[i]);
        let mut dest = (self.units.order_x[i],self.units.order_z[i]);
        let r = kind.stats().radius;
        if kind == UnitKind::Infantry && self.units.order[i] == OrderKind::Move &&
            self.standing_house(dest.0,dest.1).is_some_and(|o|(o.x,o.z)==dest) {
            dest = self.terrain.entrance(pos,dest,r);
        }
        self.terrain.steer(&mut self.routes[i],pos,dest,r);
    }

    pub fn follow_selected(&mut self, target: usize) -> usize {
        if target >= MAX_UNITS || !self.units.alive[target] || self.units.embarked_in[target]>=0 { return 0; }
        let mut count = 0;
        for i in 0..MAX_UNITS {
            if i==target || !self.units.selected[i] || !self.units.alive[i] ||
                self.units.faction[i]!=FACTION_BLUE || self.units.embarked_in[i]>=0 ||
                self.units.order[i]==OrderKind::LeaveBattle { continue; }
            // Reject loops, including indirect ones in group orders.
            let mut leader = target;
            for _ in 0..MAX_UNITS {
                if leader==i || self.units.order[leader]!=OrderKind::Follow { break; }
                let next = self.units.target_id[leader] as usize;
                if next>=MAX_UNITS { break; }
                leader=next;
            }
            if leader==i { continue; }
            self.waypoints[i].clear();
            self.units.order[i]=OrderKind::Follow;
            self.units.target_id[i]=target as i16;
            self.follow_birth[i]=self.spawn_tick[target];
            self.units.order_x[i]=self.units.x[target];
            self.units.order_z[i]=self.units.z[target];
            self.zone_assignment[i] = u8::MAX;
            self.manual_path[i]=true;
            self.routes[i]=Default::default();
            self.preview_route(i);
            count+=1;
        }
        count
    }

    pub fn step(&mut self) {
        if self.paused || self.winner >= 0 {
            self.pack_render_buffers();
            return;
        }

        self.tick = self.tick.wrapping_add(1);
        self.match_time += DT;
        self.render_beam_len = 0;

        if (self.tick % 3) == 1 {
            self.update_fog_of_war(true);
        }

        self.step_commander_nn(true);
        self.step_neural_pilots(true);

        self.update_ai(FACTION_RED, DT);
        if (self.ai_blue_enabled && !self.cmd_nn_enabled) || !self.overrides.is_empty() {
            self.update_ai(FACTION_BLUE, DT);
        }

        self.step_units(DT, false);
        self.step_projectiles(DT, false);
        self.step_particles(DT);
        self.step_zones_and_scoring(DT);
        self.pack_render_buffers();
    }

    /// Ultra-fast headless simulation tick for in-browser Rust evolutionary training (skips cosmetic particles & GPU packing).
    pub fn step_headless(&mut self) {
        if self.winner >= 0 {
            return;
        }
        self.tick = self.tick.wrapping_add(1);
        self.match_time += DT;

        if (self.tick % 6) == 1 {
            self.update_fog_of_war(false);
        }

        self.step_commander_nn(false);
        self.step_neural_pilots(false);
        self.update_ai(FACTION_RED, DT);
        if (self.ai_blue_enabled && !self.cmd_nn_enabled) || !self.overrides.is_empty() {
            self.update_ai(FACTION_BLUE, DT);
        }

        self.step_units(DT, true);
        self.step_projectiles(DT, true);
        self.step_zones_and_scoring(DT);
    }

    fn step_commander_nn(&mut self, record_telemetry: bool) {
        if self.matchup.is_some() {
            if self.tick % 60 == 2 {
                for f in [FACTION_BLUE, FACTION_RED] {
                    if f == FACTION_BLUE && !self.ai_blue_enabled { continue; }
                    for seat in 0..self.commanders {
                        if let Some(&brain)=self.commander_brain(f as usize,seat) {
                            self.seat=seat;
                            apply_commander_nn(self,f,&brain,record_telemetry && f==FACTION_BLUE && seat==0);
                        }
                    }
                    self.seat=0;
                }
            }
            return;
        }
        if !self.cmd_nn_enabled {
            if record_telemetry {
                self.cmd_telemetry.enabled = 0.0;
            }
            return;
        }
        // Run strategic Commander Network at 1 Hz (every 60 ticks, starting right after initial fog pass on tick 2)
        if (self.tick % 60) != 2 {
            return;
        }
        let brain = self.cmd_brain;
        apply_commander_nn(self, FACTION_BLUE, &brain, record_telemetry);
    }

    fn step_neural_pilots(&mut self, record_telemetry: bool) {
        if !self.overrides.is_empty() && self.tick % 6 == 1 {
            for u in 0..MAX_UNITS {
                if !self.units.alive[u] || self.manual_path[u] || self.units.embarked_in[u]>=0
                    || self.units.order[u] == OrderKind::LeaveBattle {continue;}
                if let Some(brain) = self.controller_override(u).and_then(|c| c.brain) {
                    apply_attack_heli_nn(self,u,&brain,false);
                }
            }
        }
        // A live commander change can coexist with a standalone Lab pilot.
        if self.matchup.is_some() && !self.heli_nn_enabled {
            if self.tick % 6 != 1 { return; }
            let mut recorded = false;
            for u in 0..MAX_UNITS {
                if !self.units.alive[u] || self.manual_path[u] || self.units.embarked_in[u]>=0
                    || self.units.order[u] == OrderKind::LeaveBattle { continue; }
                let f = self.units.faction[u];
                if f == FACTION_BLUE && !self.ai_blue_enabled { continue; }
                let kind = self.units.kind[u];
                if self.controller_override(u).is_some() { continue; }
                if let Some(brain) = self.matchup.as_ref().unwrap()[f as usize].pilots[kind as usize] {
                    let inspect = record_telemetry && f == FACTION_BLUE && kind == self.pilot_kind
                        && (!recorded || self.units.selected[u]);
                    apply_attack_heli_nn(self, u, &brain, inspect);
                    recorded |= inspect;
                }
            }
            if record_telemetry && !recorded { self.nn_telemetry.enabled = 0.; }
            return;
        }
        if !self.heli_nn_enabled {
            if record_telemetry {
                self.nn_telemetry.enabled = 0.0;
            }
            return;
        }
        // Run neural inference at 10 Hz (every 6 ticks) for smooth, responsive tactical flying
        if (self.tick % 6) != 1 {
            return;
        }
        let brain = self.heli_brain;
        // Prefer recording telemetry of a selected Blue Attack Heli, else first alive Blue Attack Heli
        let mut telemetry_slot: i32 = -1;
        if record_telemetry {
            for u in 0..MAX_UNITS {
                if self.units.alive[u]
                    && self.units.faction[u] == FACTION_BLUE
                    && self.units.kind[u] == self.pilot_kind && self.units.embarked_in[u] < 0 && self.controller_override(u).is_none()
                {
                    if self.units.selected[u] {
                        telemetry_slot = u as i32;
                        break;
                    }
                    if telemetry_slot < 0 {
                        telemetry_slot = u as i32;
                    }
                }
            }
        }
        for u in 0..MAX_UNITS {
            if self.units.alive[u]
                && self.units.faction[u] == FACTION_BLUE
                && self.units.kind[u] == self.pilot_kind && self.units.embarked_in[u] < 0 && self.controller_override(u).is_none()
                && !self.manual_path[u]
            {
                apply_attack_heli_nn(self, u, &brain, record_telemetry && telemetry_slot == u as i32);
            }
        }
    }

    fn step_units(&mut self, dt: f32, headless: bool) {
        for i in 0..MAX_UNITS {
            if !self.units.alive[i] {
                continue;
            }
            if self.units.hit_flash[i] > 0.0 {
                self.units.hit_flash[i] = (self.units.hit_flash[i] - dt * 4.5).max(0.0);
            }
            let refilled_last_tick = self.units.resupply_fx[i] > 0.0;
            // Only show service effects for transfers made this tick.
            self.units.repair_fx[i] = 0.0;
            self.units.resupply_fx[i] = 0.0;
            for cd in &mut self.units.extra_cd[i] { *cd = (*cd - dt).max(0.0); }
            if self.units.cooldown[i] > 0.0 {
                self.units.cooldown[i] = (self.units.cooldown[i] - dt).max(0.0);
            }
            if self.units.recoil[i] > 0.0 {
                self.units.recoil[i] = (self.units.recoil[i] - dt * 2.8).max(0.0);
            }

            // Embarked infantry are updated by their transport after it moves.
            let host = self.units.embarked_in[i];
            if host >= 0 {
                let h = host as usize;
                if !self.units.alive[h] {
                    self.units.alive[i] = false;
                }
                continue;
            }

            let kind = self.units.kind[i];
            let stats = kind.stats();
            let faction = self.units.faction[i];

            if kind.is_air() {
                let spin_speed = if kind == UnitKind::AttackHeli { 24.0 } else { 19.0 };
                self.units.rotor_angle[i] =
                    (self.units.rotor_angle[i] + spin_speed * dt) % core::f32::consts::TAU;
            }

            // Process queued burst / salvo shots (3-rocket heli salvos, 3-round rifle/autocannon bursts)
            if self.units.burst_left[i] > 0 {
                self.units.burst_timer[i] -= dt;
                if self.units.burst_timer[i] <= 0.0 {
                    let bt = self.units.burst_target[i];
                    if bt >= 0 && self.units.alive[bt as usize] && self.units.embarked_in[bt as usize] < 0
                        && self.can_engage(kind, self.units.kind[bt as usize]) {
                        self.spawn_weapon_projectile(i, bt as usize, Shot::Followup, headless);
                        self.units.burst_left[i] -= 1;
                        self.units.burst_timer[i] = if kind == UnitKind::AttackHeli { 0.11 } else { 0.09 };
                    } else {
                        self.units.burst_left[i] = 0;
                    }
                }
            }

            if !matches!(self.units.order[i], OrderKind::AttackMove | OrderKind::UnloadAt | OrderKind::Idle) {
                self.zone_assignment[i] = u8::MAX;
            }
            // Embarkation / disembarkation state machine
            let unloading = self.units.order[i] == OrderKind::UnloadAt && self.units.cargo_count[i] > 0;
            if !unloading { self.units.unload_ticks[i] = 0; }
            match self.units.order[i] {
                OrderKind::Follow => {
                    let t = self.units.target_id[i] as usize;
                    if t>=MAX_UNITS || !self.units.alive[t] || self.units.embarked_in[t]>=0 ||
                        self.spawn_tick[t]!=self.follow_birth[i] ||
                        (self.units.faction[t]!=faction && !self.observes(i,t)) {
                        self.units.order[i]=OrderKind::Idle;
                        self.units.target_id[i]=-1;
                    } else {
                        self.units.order_x[i]=self.units.x[t];
                        self.units.order_z[i]=self.units.z[t];
                    }
                }
                OrderKind::BoardTransport => {
                    let tid = self.units.target_id[i];
                    if tid < 0
                        || !self.units.alive[tid as usize]
                        || !self.units.kind[tid as usize].is_transport()
                        || self.units.faction[tid as usize] != faction
                        || (self.units.cargo_count[tid as usize] as usize) >= cargo_limit()
                    {
                        self.units.order[i] = OrderKind::Idle;
                        self.units.target_id[i] = -1;
                    } else {
                        let t = tid as usize;
                        self.units.order_x[i] = self.units.x[t];
                        self.units.order_z[i] = self.units.z[t];
                        let dx = self.units.x[t] - self.units.x[i];
                        let dz = self.units.z[t] - self.units.z[i];
                        let d2 = dx * dx + dz * dz;
                        if d2 < 24.0 * 24.0 {
                            self.units.hover_low[t] = true;
                            let gy_t = self.ground_height(self.units.x[t], self.units.z[t]);
                            self.push_beam(
                                self.units.x[t],
                                self.units.y[t] - 1.5,
                                self.units.z[t],
                                self.units.x[i],
                                self.units.y[i] + 1.8,
                                self.units.z[i],
                                2.0,
                                0.85,
                            );
                            if d2 < 14.0 * 14.0 && (self.units.y[t] - gy_t) < 10.5 {
                                self.embark_unit(i, t);
                                continue;
                            }
                        }
                    }
                }
                OrderKind::PickupInfantry => {
                    let tid = self.units.target_id[i];
                    if tid < 0
                        || !self.units.alive[tid as usize]
                        || self.units.embarked_in[tid as usize] >= 0
                        || (self.units.cargo_count[i] as usize) >= cargo_limit()
                    {
                        self.units.order[i] = OrderKind::Idle;
                        self.units.target_id[i] = -1;
                    } else {
                        let inf = tid as usize;
                        self.units.order_x[i] = self.units.x[inf];
                        self.units.order_z[i] = self.units.z[inf];
                        let dx = self.units.x[inf] - self.units.x[i];
                        let dz = self.units.z[inf] - self.units.z[i];
                        let d2 = dx * dx + dz * dz;
                        if d2 < 24.0 * 24.0 {
                            self.units.hover_low[i] = true;
                            let gy = self.ground_height(self.units.x[i], self.units.z[i]);
                            self.push_beam(
                                self.units.x[i],
                                self.units.y[i] - 1.5,
                                self.units.z[i],
                                self.units.x[inf],
                                self.units.y[inf] + 1.8,
                                self.units.z[inf],
                                2.0,
                                0.85,
                            );
                            if d2 < 15.0 * 15.0 && (self.units.y[i] - gy) < 10.5 {
                                self.embark_unit(inf, i);
                                self.units.order[i] = OrderKind::Idle;
                                self.units.target_id[i] = -1;
                            }
                        }
                    }
                }
                OrderKind::UnloadAt => {
                    if self.units.cargo_count[i] == 0 {
                        self.finish_leg(i);
                    } else {
                        let dx = self.units.order_x[i] - self.units.x[i];
                        let dz = self.units.order_z[i] - self.units.z[i];
                        let d2 = dx * dx + dz * dz;
                        if d2 < 18.0 * 18.0 {
                            self.units.hover_low[i] = true;
                            let gy = self.ground_height(self.units.x[i], self.units.z[i]);
                            self.push_beam(
                                self.units.x[i],
                                self.units.y[i] - 1.5,
                                self.units.z[i],
                                self.units.x[i],
                                gy + 0.5,
                                self.units.z[i],
                                2.0,
                                0.9,
                            );
                            if (self.units.y[i] - gy) < 9.0 {
                                self.units.unload_ticks[i] += 1;
                                if self.units.unload_ticks[i] as f32 * dt >= unload_seconds() {
                                    self.disembark_all(i);
                                    self.units.unload_ticks[i] = 0;
                                    self.finish_leg(i);
                                }
                            } else {
                                self.units.unload_ticks[i] = 0;
                            }
                        } else {
                            self.units.unload_ticks[i] = 0;
                        }
                    }
                }
                OrderKind::ResupplyAt => {
                    let tid = self.units.target_id[i];
                    if tid >= 0
                        && self.units.alive[tid as usize]
                        && self.units.order[tid as usize] != OrderKind::LeaveBattle
                        && self.units.ammo[tid as usize] > 0.05
                    {
                        self.units.order_x[i] = self.units.x[tid as usize];
                        self.units.order_z[i] = self.units.z[tid as usize];
                    } else if tid >= 0 {
                        // Target support truck died or ran dry and is withdrawing -> return to HQ for buyback
                        let (hx, hz) = Self::hq_pos(faction);
                        self.units.target_id[i] = -1;
                        self.units.order_x[i] = hx;
                        self.units.order_z[i] = hz;
                    }
                    // Let a transfer already in progress finish before accepting new orders.
                    let receiving = refilled_last_tick && self.units.lowest_pool(i, stats) < 1.0;
                    if !receiving && self.units.lowest_pool(i, stats) >= 0.9
                        && self.units.hp[i] >= stats.max_hp * 0.85
                    {
                        self.units.order[i] = OrderKind::Idle;
                        self.units.target_id[i] = -1;
                    }
                }
                OrderKind::LeaveBattle => {
                    let (hx,hz)=Self::hq_pos(faction);
                    self.units.order_x[i]=hx;
                    self.units.order_z[i]=hz;
                }
                _ => {}
            }

            // Target acquisition (strictly gated by Fog of War visibility!)
            let mut combat_target: i32 = -1;
            if kind != UnitKind::SupportVehicle && (self.units.ammo[i] >= 1.0 || self.units.extra_ammo[i].iter().any(|&n| n >= 1.0)) {
                if self.units.order[i] == OrderKind::AttackUnit {
                    let tid = self.units.target_id[i];
                    if tid >= 0
                        && self.units.alive[tid as usize]
                        && self.units.embarked_in[tid as usize] < 0
                        && self.units.faction[tid as usize] != faction
                        && self.spotted_by[faction as usize][tid as usize]
                        && self.has_ammo_for(i, self.units.kind[tid as usize])
                        && self.can_engage(kind, self.units.kind[tid as usize])
                    {
                        combat_target = tid as i32;
                    } else {
                        self.units.order[i] = OrderKind::Idle;
                        self.units.target_id[i] = -1;
                    }
                }
                if combat_target < 0 {
                    combat_target = self.find_best_target(i);
                }
            }

            self.units.engaged[i] = combat_target >= 0;

            // Entry is explicit. A passing squad cannot use a house as a shortcut.
            let mut entering = false;
            if kind == UnitKind::Infantry {
                if self.units.order[i] == OrderKind::Move {
                    let (gx,gz) = (self.units.order_x[i],self.units.order_z[i]);
                    entering = self.standing_house(gx,gz).is_some_and(|o|(o.x,o.z)==(gx,gz));
                    if entering && (self.units.x[i]-gx).hypot(self.units.z[i]-gz) <= 15.0 {
                        self.entrances[i].get_or_insert((self.units.x[i],self.units.z[i]));
                        self.units.x[i] = gx;
                        self.units.z[i] = gz;
                        self.finish_leg(i);
                        entering = false;
                    }
                }
                if self.units.order[i] != OrderKind::Idle {
                    if let Some((x,z)) = self.entrances[i].take() {
                        self.units.x[i] = x;
                        self.units.z[i] = z;
                        self.routes[i] = Default::default();
                    }
                }
            }
            let sheltered = self.entrances[i].is_some();
            // Desired movement
            let mut want_move = false;
            let mut goal_x = self.units.order_x[i];
            let mut goal_z = self.units.order_z[i];
            let mut stop_dist = 6.0_f32;

            match self.units.order[i] {
                OrderKind::Move
                | OrderKind::BoardTransport
                | OrderKind::PickupInfantry
                | OrderKind::UnloadAt => {
                    want_move = true;
                    stop_dist = if self.units.order[i] == OrderKind::UnloadAt { 9.0 } else { 7.0 };
                }
                OrderKind::Follow => {
                    let t=self.units.target_id[i] as usize;
                    stop_dist=stats.radius+self.units.kind[t].stats().radius+4.;
                    want_move=true;
                    if (goal_x-self.units.x[i]).hypot(goal_z-self.units.z[i])<=stop_dist {
                        self.routes[i]=Default::default();
                    }
                }
                OrderKind::ResupplyAt => {
                    want_move = true;
                    stop_dist = if self.units.target_id[i]>=0 { (support_radius()*0.8).min(20.) } else { 20. };
                }
                OrderKind::LeaveBattle => {
                    want_move = true;
                    stop_dist = 2.0;
                }
                OrderKind::AttackMove => {
                    if combat_target >= 0 {
                        let t = combat_target as usize;
                        let r = self.weapon_range(kind, self.units.kind[t]);
                        let dx = self.units.x[t] - self.units.x[i];
                        let dz = self.units.z[t] - self.units.z[i];
                        let clear = self.has_clear_trajectory(i, t);
                        if dx * dx + dz * dz > (r * 0.85) * (r * 0.85) || !clear {
                            want_move = true;
                            if kind == UnitKind::Tank {
                                // Keep the ordered route through intermittent contacts.
                                // Replacing it every tick makes a pivoting hull chase
                                // different grid corners without ever starting to move.
                                stop_dist = 8.0;
                            } else if !clear {
                                // Sidestep laterally around obstructing unit/rock/hill to gain clear fire line!
                                let d = (dx * dx + dz * dz).sqrt().max(1.0);
                                let side = if (i & 1) == 0 { 1.0 } else { -1.0 };
                                goal_x = self.units.x[i] + (-dz / d) * 32.0 * side + (dx / d) * 18.0;
                                goal_z = self.units.z[i] + (dx / d) * 32.0 * side + (dz / d) * 18.0;
                                stop_dist = 4.0;
                            } else {
                                goal_x = self.units.x[t];
                                goal_z = self.units.z[t];
                                stop_dist = r * 0.78;
                            }
                        }
                    } else {
                        want_move = true;
                        stop_dist = 8.0;
                    }
                }
                OrderKind::AttackUnit => {
                    if combat_target >= 0 {
                        let t = combat_target as usize;
                        let r = self.weapon_range(kind, self.units.kind[t]);
                        let dx = self.units.x[t] - self.units.x[i];
                        let dz = self.units.z[t] - self.units.z[i];
                        let clear = self.has_clear_trajectory(i, t);
                        if dx * dx + dz * dz > (r * 0.85) * (r * 0.85) || !clear {
                            want_move = true;
                            if !clear {
                                let d = (dx * dx + dz * dz).sqrt().max(1.0);
                                let side = if (i & 1) == 0 { 1.0 } else { -1.0 };
                                goal_x = self.units.x[i] + (-dz / d) * 32.0 * side + (dx / d) * 18.0;
                                goal_z = self.units.z[i] + (dx / d) * 32.0 * side + (dz / d) * 18.0;
                                stop_dist = 4.0;
                            } else {
                                goal_x = self.units.x[t];
                                goal_z = self.units.z[t];
                                stop_dist = r * 0.76;
                            }
                        }
                    }
                }
                OrderKind::Idle => {}
            }

            // Stay on the paved exit for the short trip out of HQ, then resume the original goal.
            if kind==UnitKind::Infantry && !self.manual_path[i] && combat_target<0 &&
                self.units.order[i]==OrderKind::AttackMove && want_move {
                let x=self.units.x[i];
                let sign=if faction==FACTION_BLUE {-1.} else {1.};
                let hq=crate::math::HQ_X;
                if x*sign>hq-71. && x*sign<=hq-20. && goal_x*sign<hq-85. &&
                    (self.units.z[i]-road_center(x)).abs()<4.25 {
                    goal_x=sign*(hq-81.);
                    goal_z=road_center(goal_x);
                    stop_dist=2.;
                }
            }

            // Brake inside the service area even between AI decisions.
            if kind == UnitKind::SupportVehicle && !self.manual_path[i]
                && self.units.order[i] == OrderKind::Move && self.units.target_id[i] >= 0 {
                let u = self.units.target_id[i] as usize;
                if self.service_need(i, u).is_some() {
                    goal_x = self.units.x[u];
                    goal_z = self.units.z[u];
                    stop_dist = support_radius() * 0.94;
                } else {
                    want_move = false;
                    self.units.order[i] = OrderKind::Idle;
                    self.units.target_id[i] = -1;
                }
            }
            if !headless {
                let distant = (goal_x-self.units.x[i]).hypot(goal_z-self.units.z[i]) > stop_dist;
                self.heading_goal[i] = (want_move && (entering || distant)).then_some((goal_x,goal_z));
            }
            let mut waypoint = false;
            if want_move && !kind.is_air() {
                let pos = (self.units.x[i],self.units.z[i]);
                let dest = if entering {
                    self.terrain.entrance(pos, (goal_x,goal_z), stats.radius)
                } else {
                    (goal_x,goal_z)
                };
                if entering || (goal_x-pos.0).hypot(goal_z-pos.1) > stop_dist {
                    let (next, intermediate) = self.terrain.steer(&mut self.routes[i],pos,dest,stats.radius);
                    (goal_x,goal_z) = next;
                    waypoint = intermediate;
                    if intermediate || entering { stop_dist = 0.1; }
                }
            }
            let max_speed = speed_limit(kind, self.units.x[i], self.units.z[i]);
            let mut dvx = 0.0_f32;
            let mut dvz = 0.0_f32;
            if want_move {
                let dx = goal_x - self.units.x[i];
                let dz = goal_z - self.units.z[i];
                let dist = (dx * dx + dz * dz).sqrt();
                if dist > stop_dist {
                    let speed_scale = if !waypoint && kind != UnitKind::Infantry && dist < stop_dist + 12.0 {
                        ((dist - stop_dist) / 12.0).clamp(0.25, 1.0)
                    } else {
                        1.0
                    };
                    dvx = (dx / dist) * max_speed * speed_scale;
                    dvz = (dz / dist) * max_speed * speed_scale;
                } else if matches!(self.units.order[i], OrderKind::Move | OrderKind::AttackMove) {
                    self.finish_leg(i);
                }
            }

            // Preserve pending travel orders and suppress separation during the pause.
            let locked = self.units.movement_lock[i] > 0;
            let travel_requested = dvx != 0.0 || dvz != 0.0;
            if locked {
                self.units.movement_lock[i] -= 1;
                dvx = 0.0;
                dvz = 0.0;
            }
            // Separation within altitude band
            let is_air = kind.is_air();
            let tracked = matches!(kind, UnitKind::Tank | UnitKind::Artillery);
            let mut sep_x = 0.0_f32;
            let mut sep_z = 0.0_f32;
            for j in 0..MAX_UNITS {
                if i == j || !self.units.alive[j] || self.units.embarked_in[j] >= 0 {
                    continue;
                }
                if self.units.kind[j].is_air() != is_air {
                    continue;
                }
                let buffer = if tracked && !travel_requested {0.} else {3.};
                let min_d = stats.radius + self.units.kind[j].stats().radius + buffer;
                let dx = self.units.x[i] - self.units.x[j];
                let dz = self.units.z[i] - self.units.z[j];
                let d2 = dx * dx + dz * dz;
                if d2 < min_d * min_d {
                    let d = d2.sqrt().max(0.1);
                    let push = ((min_d - d) / min_d) * 26.0;
                    sep_x += (dx / d) * push;
                    sep_z += (dz / d) * push;
                }
            }

            if sheltered || entering || locked {
                sep_x = 0.0;
                sep_z = 0.0;
            }
            let mut target_vx = dvx + sep_x;
            let mut target_vz = dvz + sep_z;
            // A soft spacing buffer must not spin a waiting tank or push a
            // moving one across a blocked grid corner. Keep the planned route there.
            if tracked && travel_requested && !locked {
                let pos=(self.units.x[i],self.units.z[i]);
                let ahead=4.0/target_vx.hypot(target_vz).max(0.01);
                let probe=(pos.0+target_vx*ahead,pos.1+target_vz*ahead);
                if !self.terrain.can_step(pos,probe,stats.radius) {
                    target_vx=dvx;
                    target_vz=dvz;
                }
            }
            // Turn from the requested direction even at rest. Brake for a
            // sharp change of course, then pivot before driving forward.
            let tank = kind == UnitKind::Tank;
            let mut reverse = false;
            if tank && self.recent_hit(i) > 0. && self.units.facing_source[i].is_some() {
                let (source,mut heading) = self.units.facing_source[i].unwrap();
                let j = self.records[source][0] as usize;
                // Only update the last incoming direction while the original unit is visible.
                if self.record_id[j] == source && self.units.alive[j] && self.observes(i,j) {
                    heading = (self.units.z[j]-self.units.z[i]).atan2(self.units.x[j]-self.units.x[i]);
                    self.units.facing_source[i] = Some((source,heading));
                }
                let yaw = turn_toward(self.units.yaw[i],heading,stats.turn_rate*dt);
                self.units.yaw[i] = yaw;
                let along = target_vx*yaw.cos()+target_vz*yaw.sin();
                let forward = self.units.vx[i]*yaw.cos()+self.units.vz[i]*yaw.sin();
                reverse = forward < 0. || (forward == 0. && along < 0.);
                if wrap_angle(heading-yaw).abs()>0.001 || along.abs()<0.98*target_vx.hypot(target_vz)
                    || forward*along < 0. {
                    target_vx=0.;
                    target_vz=0.;
                }
            } else if tracked && target_vx.hypot(target_vz) > 0.001 {
                let heading = target_vz.atan2(target_vx);
                let yaw = turn_toward(self.units.yaw[i], heading, stats.turn_rate * dt);
                self.units.yaw[i] = yaw;
                let remaining = wrap_angle(heading - yaw).abs();
                let stationary = self.units.vx[i].hypot(self.units.vz[i]) < 0.05;
                if remaining > 25.0_f32.to_radians() || (stationary && remaining > 0.0001) {
                    target_vx = 0.0;
                    target_vz = 0.0;
                }
            }
            // Keep steering and braking responsive, but limit the net speed
            // gain per tick, including any push from nearby units.
            let walking = kind == UnitKind::Infantry;
            let prior = (self.units.vx[i].powi(2) + self.units.vz[i].powi(2)).sqrt();
            let speed_limit = max_speed.min(prior + stats.acceleration * dt);
            let response = stats.response;
            let blend = (response * dt).min(1.0);
            self.units.vx[i] = lerp(self.units.vx[i], target_vx, blend);
            self.units.vz[i] = lerp(self.units.vz[i], target_vz, blend);

            let mut spd = (self.units.vx[i] * self.units.vx[i] + self.units.vz[i] * self.units.vz[i]).sqrt();
            if spd > speed_limit {
                let s = speed_limit / spd;
                self.units.vx[i] *= s;
                self.units.vz[i] *= s;
                spd = speed_limit;
            }
            // Finish braking instead of approaching zero asymptotically.
            if spd < 0.05 && ((target_vx == 0.0 && target_vz == 0.0)
                || (dvx == 0.0 && dvz == 0.0 && target_vx.hypot(target_vz) < 0.05)) {
                self.units.vx[i] = 0.0;
                self.units.vz[i] = 0.0;
                spd = 0.0;
            }
            if tracked {
                // Tracks move along the hull axis, without lateral sliding.
                let signed_speed = if reverse { -spd } else { spd };
                self.units.vx[i] = signed_speed * self.units.yaw[i].cos();
                self.units.vz[i] = signed_speed * self.units.yaw[i].sin();
            }
            if !is_air {
                let pos = (self.units.x[i],self.units.z[i]);
                let next = (clamp_world(pos.0+self.units.vx[i]*dt),clamp_world(pos.1+self.units.vz[i]*dt));
                if sheltered || !self.terrain.can_step(pos,next,stats.radius) {
                    if !sheltered {
                        self.routes[i] = Default::default();
                    }
                    self.units.vx[i] = 0.0;
                    self.units.vz[i] = 0.0;
                    spd = 0.0;
                }
            }
            let raw_accel = (spd - prior) / dt;
            // Smoothed longitudinal acceleration (m/s²): + speeding up, - braking
            let a = lerp(self.units.accel_ms2[i], raw_accel, (6.0 * dt).min(1.0));
            self.units.accel_ms2[i] = if a.abs() < 0.05 { 0.0 } else { a };
            self.units.speed_kmh[i] = spd * 3.6;

            self.units.x[i] = clamp_world(self.units.x[i] + self.units.vx[i] * dt);
            self.units.z[i] = clamp_world(self.units.z[i] + self.units.vz[i] * dt);

            let gy = self.ground_height(self.units.x[i], self.units.z[i]);
            if is_air {
                let target_alt = if self.units.hover_low[i] {
                    5.2
                } else {
                    stats.cruise_alt + 0.9 * (self.match_time * 2.1 + i as f32).sin()
                };
                // Consume boarding requests here so infantry later in the slot order
                // can request descent for the next tick.
                self.units.hover_low[i] = false;
                let target_y = gy + target_alt;
                if kind == UnitKind::TransportHeli {
                    let limit = vertical_speed() * dt;
                    let dy = (target_y - self.units.y[i]).clamp(-limit, limit);
                    self.units.y[i] = (self.units.y[i] + dy).max(gy);
                } else {
                    self.units.y[i] = lerp(self.units.y[i], target_y, (3.6 * dt).min(1.0));
                }
                let fwd = self.units.vx[i] * self.units.yaw[i].cos()
                    + self.units.vz[i] * self.units.yaw[i].sin();
                let desired_pitch = (fwd / stats.speed).clamp(-0.22, 0.30) * 0.34;
                self.units.pitch[i] = lerp(self.units.pitch[i], desired_pitch, (5.5 * dt).min(1.0));
            } else {
                self.units.y[i] = gy;
                // Ground vehicles realistically pitch with hill slope!
                if matches!(
                    kind,
                    UnitKind::Tank | UnitKind::Stryker | UnitKind::SupportVehicle | UnitKind::AntiAir | UnitKind::Artillery
                ) {
                    let slope_p = terrain_slope_pitch(self.units.x[i], self.units.z[i], self.units.yaw[i], |x,z| self.ground_height(x,z));
                    self.units.pitch[i] = lerp(self.units.pitch[i], -slope_p, (9.0 * dt).min(1.0));
                } else {
                    self.units.pitch[i] = 0.0;
                    if spd > 0.2 {
                        self.units.stride[i] =
                            (self.units.stride[i] + spd * dt * core::f32::consts::PI / (0.7 + 0.45*((spd-1.5)/2.).clamp(0.,1.))) % core::f32::consts::TAU;
                    }
                }
            }

            if !tracked && (spd > 1.2 || (walking && spd > 0.2)) {
                let move_yaw = self.units.vz[i].atan2(self.units.vx[i]);
                self.units.yaw[i] = turn_toward(self.units.yaw[i], move_yaw, stats.turn_rate * dt);
            }

            let has_turret = matches!(kind, UnitKind::Tank | UnitKind::Stryker | UnitKind::AntiAir | UnitKind::Artillery);
            let min_range = if kind == UnitKind::Artillery { 65.0 } else { 0.0 };

            if kind == UnitKind::Artillery {
                self.units.stationary_ticks[i] = if spd == 0.0 {
                    self.units.stationary_ticks[i].saturating_add(1)
                } else { 0 };
            }
            // A pending move must not be postponed indefinitely by another shot.
            let ready = kind != UnitKind::Artillery ||
                (!travel_requested && self.units.stationary_ticks[i] >= ARTILLERY_PAUSE);
            // A purchased passenger may precede its carrier in the slot list.
            for k in 0..self.units.cargo_count[i] as usize {
                let passenger = self.units.cargo_slots[i][k] as usize;
                self.units.x[passenger] = self.units.x[i];
                self.units.y[passenger] = self.units.y[i];
                self.units.z[passenger] = self.units.z[i];
            }
            // Aiming & weapon firing
            if combat_target >= 0 {
                let t = combat_target as usize;
                let dx = self.units.x[t] - self.units.x[i];
                let dz = self.units.z[t] - self.units.z[i];
                let dist = (dx * dx + dz * dz).sqrt();
                let range = self.weapon_range(kind, self.units.kind[t]);
                let aim_yaw = dz.atan2(dx);

                if has_turret {
                    let desired_rel = wrap_angle(aim_yaw - self.units.yaw[i]);
                    let turret_spd = match kind {
                        UnitKind::Tank => TANK_TURRET_RATE,
                        UnitKind::AntiAir => 5.2,
                        _ => 2.0,
                    };
                    self.units.turret_yaw[i] =
                        turn_toward(self.units.turret_yaw[i], desired_rel, turret_spd * dt);
                } else if spd < 5.0 || is_air {
                    self.units.yaw[i] = turn_toward(self.units.yaw[i], aim_yaw, stats.turn_rate * 1.5 * dt);
                }

                if ready && dist >= min_range
                    && dist <= range
                    && (self.units.cooldown[i] <= 0.0 && self.units.ammo[i] >= 1.0 ||
                        (0..2).any(|j| self.units.extra_cd[i][j] <= 0.0 && self.units.extra_ammo[i][j] >= 1.0))
                    && self.unit_can_see_target(i, t)
                    && self.has_clear_trajectory(i, t)
                {
                    let facing_err = if has_turret {
                        wrap_angle(self.units.yaw[i] + self.units.turret_yaw[i] - aim_yaw).abs()
                    } else {
                        wrap_angle(self.units.yaw[i] - aim_yaw).abs()
                    };
                    if facing_err < 0.50 {
                        if self.units.cooldown[i] <= 0.0 && self.units.ammo[i] >= 1.0 {
                            self.trigger_weapon_salvo(i, t, headless);
                        }
                        if self.units.extra_cd[i][0]<=0. && self.units.extra_ammo[i][0]>=1. {
                            self.units.extra_ammo[i][0] -= 1.;
                            self.units.extra_cd[i][0] = 0.25;
                            if !headless {
                                self.push_beam(self.units.x[i], self.units.y[i]+2.0, self.units.z[i],
                                    self.units.x[t], self.units.y[t]+2.0, self.units.z[t], 3.0, 1.0);
                            }
                            self.credit_damage(self.record_id[i], t, self.units.faction[i], kind as u8, 1., 1.0, 1.0, 0.0, 0.0, false, headless);
                        }
                        if kind==UnitKind::AttackHeli && self.units.alive[t] && self.units.kind[t]==UnitKind::Tank
                            && self.units.extra_cd[i][1]<=0. && self.units.extra_ammo[i][1]>=1.
                            && self.spawn_weapon_projectile(i,t,Shot::Missile,headless) {
                            self.units.extra_ammo[i][1]-=1.;
                            self.units.extra_cd[i][1]=3.;
                        }
                    }
                }
            } else if has_turret {
                let rate = if tank { TANK_TURRET_RATE } else { 1.4 };
                self.units.turret_yaw[i] = turn_toward(self.units.turret_yaw[i], 0.0, rate * dt);
            }
        }

        // Check this tick's actual motion on both sides before transferring anything.
        self.buy_back_returns(headless);
        self.step_logistics(dt, headless);

        self.step_aa_cram_interception(headless);
    }

    fn step_aa_cram_interception(&mut self, headless: bool) {
        if (self.tick % 8) != 0 {
            return;
        }
        let chance = interception_percent() / 100.;
        if chance == 0. { return; }
        for aa in 0..MAX_UNITS {
            if !self.units.alive[aa]
                || self.units.kind[aa] != UnitKind::AntiAir
                || self.units.ammo[aa] < 0.5
            {
                continue;
            }
            let f = self.units.faction[aa];
            let ax = self.units.x[aa];
            let ay = self.units.y[aa] + 3.8;
            let az = self.units.z[aa];

            for p_idx in 0..MAX_PROJECTILES {
                let p = self.projectiles[p_idx];
                // Intercept incoming enemy 155mm Artillery shells (kind == 4) in mid-air!
                if !p.alive || p.kind != 4 || p.faction == f || p.interception_checked {
                    continue;
                }
                let dx = p.x - ax;
                let dy = p.y - ay;
                let dz = p.z - az;
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 < 140.0 * 140.0 && p.y > ay + 8.0 {
                    // One roll per eligible shell, shared across units and simulation ticks.
                    self.projectiles[p_idx].interception_checked = true;
                    if chance < 1. && self.rng.next_f32() >= chance { continue; }
                    self.projectiles[p_idx].alive = false;
                    self.units.ammo[aa] = (self.units.ammo[aa] - 0.5).max(0.0);
                    let aim_yaw = dz.atan2(dx);
                    self.units.turret_yaw[aa] = wrap_angle(aim_yaw - self.units.yaw[aa]);
                    if !headless {
                        self.sfx_flags |= SFX_RIFLE;
                        self.interceptions.push([self.tick as f32,p.x,p.y,p.z,
                            p.source_record as f32,self.record_id[aa] as f32]);
                        // Bright cyan C-RAM interceptor beam + mid-air flak explosion!
                        self.push_beam(ax, ay, az, p.x, p.y, p.z, 2.0, 0.95);
                        self.spawn_particle(p.x, p.y, p.z, 0.0, 1.5, 0.0, 4.5, 8.0, 0.55, 0.98, 1.0, 0.30, 0.0);
                        self.spawn_particle(p.x, p.y, p.z, 0.0, 3.0, 0.0, 3.0, 6.0, 0.85, 0.88, 0.92, 0.65, -0.5);
                    }
                    break;
                }
            }
        }
    }

    fn step_logistics(&mut self, dt: f32, headless: bool) {
        // Hovering in place counts as stopped. Never use rounded HUD speed.
        fn stationary(units: &Units, i: usize) -> bool { units.vx[i] == 0.0 && units.vz[i] == 0.0 }
        // Finite onboard supply cargo: Support Vehicles do NOT regenerate supply.
        // Once depleted, they automatically withdraw from the battlefield for partial CP reimbursement.
        for s in 0..MAX_UNITS {
            if !self.units.alive[s]
                || self.units.kind[s] != UnitKind::SupportVehicle
                || self.units.order[s] == OrderKind::LeaveBattle
            {
                continue;
            }
            if self.units.ammo[s] <= 0.05 {
                self.begin_support_withdrawal(s);
                continue;
            }
            if !stationary(&self.units, s) { continue; }
            let f = self.units.faction[s];
            let sx = self.units.x[s];
            let sy = self.units.y[s];
            let sz = self.units.z[s];

            // Finish the current customer before choosing the closest waiting unit.
            let eligible = |u:usize| {
                if !stationary(&self.units,u) { return None; }
                self.service_need(s,u)?;
                let d2=(self.units.x[u]-sx).powi(2)+(self.units.z[u]-sz).powi(2);
                (d2<=support_radius().powi(2)).then_some(d2)
            };
            let retained=self.servicing[s].filter(|&(u,birth)| self.spawn_tick[u]==birth && eligible(u).is_some());
            let customer=retained.or_else(|| (0..MAX_UNITS)
                .filter_map(|u| eligible(u).map(|d|(u,d)))
                .min_by(|a,b| a.1.total_cmp(&b.1))
                .map(|(u,_)|(u,self.spawn_tick[u])));
            self.servicing[s]=customer;
            if let Some((u,_))=customer {
                let ukind = self.units.kind[u];
                let ustats = ukind.stats();

                if self.units.hp[u] < ustats.max_hp - 0.5 && self.units.ammo[s] > 0.05 {
                    let max_heal = self.units.ammo[s] / repair_cost();
                    let heal = (repair_rate() * dt).min(ustats.max_hp - self.units.hp[u]).min(max_heal);
                    if heal > 0.0 {
                        self.units.hp[u] += heal;
                        self.units.ammo[s] = (self.units.ammo[s] - heal * repair_cost()).max(0.0);
                        self.units.repair_fx[u] = 0.5;
                        self.units.repair_fx[s] = 0.5;
                        if f == FACTION_BLUE && ukind == UnitKind::AttackHeli {
                            self.blue_heli_resupply_ticks += 1;
                        }
                        if !headless {
                            self.sfx_flags |= SFX_REPAIR;
                            self.push_beam(
                                sx,
                                sy + 3.6,
                                sz,
                                self.units.x[u],
                                self.units.y[u] + 2.0,
                                self.units.z[u],
                                0.0,
                                0.88,
                            );
                        }
                    }
                }

                if ukind != UnitKind::SupportVehicle
                    && self.units.lowest_pool(u, ustats) < 1.0
                    && self.units.ammo[s] > 0.05
                {
                    let max_add = self.units.ammo[s] / refill_cost();
                    let add = self.units.refill(u, ustats, (refill_rate() * dt / 5.).min(max_add));
                    if add > 0.0 {
                        self.units.ammo[s] = (self.units.ammo[s] - add * refill_cost()).max(0.0);
                        self.units.resupply_fx[u] = 0.5;
                        self.units.resupply_fx[s] = 0.5;
                        if f == FACTION_BLUE && ukind == UnitKind::AttackHeli {
                            self.blue_heli_resupply_ticks += 1;
                        }
                        if !headless {
                            self.push_beam(
                                sx,
                                sy + 4.1,
                                sz,
                                self.units.x[u],
                                self.units.y[u] + 2.6,
                                self.units.z[u],
                                1.0,
                                0.88,
                            );
                        }
                    }
                }
            }

            if self.units.ammo[s] <= 0.05 {
                self.begin_support_withdrawal(s);
            }
        }

    }

    // A return is a sale, never a destruction or a kill. New deployments
    // stay protected until they exit HQ or receive an explicit return order.
    fn buy_back_returns(&mut self, headless: bool) {
        for i in 0..MAX_UNITS {
            if !self.units.alive[i] || self.units.embarked_in[i]>=0 { continue; }
            let side=self.units.faction[i];
            let (hx,hz)=Self::hq_pos(side);
            let (x,z)=(self.units.x[i],self.units.z[i]);
            if (x-hx).powi(2)+(z-hz).powi(2)>=HQ_RETURN_RADIUS.powi(2) {
                self.left_hq[i]=true;
                continue;
            }
            if !self.left_hq[i] && self.units.effective_order(i)!=OrderKind::LeaveBattle {continue;}
            let mut refund=0.;
            let cargo=self.units.cargo_slots[i];
            for id in std::iter::once(i).chain(cargo.into_iter().filter(|&u|u>=0).map(|u|u as usize)) {
                if !self.units.alive[id] || (id!=i && self.units.embarked_in[id]!=i as i16) {continue;}
                refund+=self.units.kind[id].stats().cost/3.;
                self.units.alive[id]=false;
                self.units.selected[id]=false;
                self.units.embarked_in[id]=-1;
                self.units.order[id]=OrderKind::Idle;
                self.units.target_id[id]=-1;
                self.waypoints[id].clear();
                self.routes[id]=Default::default();
                self.manual_path[id]=false;
                self.heading_goal[id]=None;
                self.servicing[id]=None;
            }
            self.units.cargo_count[i]=0;
            self.units.cargo_slots[i].fill(-1);
            self.requisition[side as usize]+=refund;
            if side==FACTION_BLUE {
                self.support_refund_count+=1;
                self.support_refund_last=refund;
                if !headless {self.sfx_flags|=SFX_REFUND;}
            }
            if !headless {
                self.spawn_particle(x,self.units.y[i]+2.5,z,0.,5.,0.,4.,7.,0.25,0.96,0.62,0.75,-1.);
            }
        }
    }

    #[inline]
    fn begin_support_withdrawal(&mut self, s: usize) {
        self.units.ammo[s] = 0.0;
        self.units.order[s] = OrderKind::LeaveBattle;
        self.units.target_id[s] = -1;
        let f = self.units.faction[s];
        (self.units.order_x[s],self.units.order_z[s])=Self::hq_pos(f);
    }

    pub fn embark_unit(&mut self, inf: usize, trans: usize) -> bool {
        if !self.units.alive[inf]
            || !self.units.alive[trans]
            || self.units.kind[inf] != UnitKind::Infantry
            || !self.units.kind[trans].is_transport()
            || self.units.faction[inf] != self.units.faction[trans]
            || self.units.embarked_in[inf] >= 0
        {
            return false;
        }
        let c = self.units.cargo_count[trans] as usize;
        if c >= cargo_limit() {
            return false;
        }
        self.units.cargo_slots[trans][c] = inf as i16;
        self.units.cargo_count[trans] = (c + 1) as u8;
        self.entrances[inf] = None;
        self.routes[inf] = Default::default();
        self.units.embarked_in[inf] = trans as i16;
        self.units.x[inf] = self.units.x[trans];
        self.units.y[inf] = self.units.y[trans];
        self.units.z[inf] = self.units.z[trans];
        self.units.selected[inf] = false;
        self.units.order[inf] = OrderKind::Idle;
        self.units.target_id[inf] = -1;
        self.sfx_flags |= SFX_AIRLIFT;
        true
    }

    pub fn disembark_all(&mut self, trans: usize) -> usize {
        if !self.units.alive[trans] || !self.units.kind[trans].is_transport() {
            return 0;
        }
        let count = self.units.cargo_count[trans] as usize;
        if count == 0 {
            return 0;
        }
        let tx = self.units.x[trans];
        let tz = self.units.z[trans];
        let mut deployed = 0usize;
        for k in 0..count {
            let slot = self.units.cargo_slots[trans][k];
            self.units.cargo_slots[trans][k] = -1;
            if slot < 0 || !self.units.alive[slot as usize] {
                continue;
            }
            let inf = slot as usize;
            let angle = (k as f32 / count as f32) * core::f32::consts::TAU;
            let nx = clamp_world(tx + angle.cos() * 11.0);
            let nz = clamp_world(tz + angle.sin() * 11.0);
            let (nx,nz) = self.terrain.nearest((nx,nz),UnitKind::Infantry.stats().radius);
            self.units.embarked_in[inf] = -1;
            self.units.x[inf] = nx;
            self.units.z[inf] = nz;
            self.units.y[inf] = self.ground_height(nx, nz);
            self.units.order[inf] = OrderKind::AttackMove;
            self.units.order_x[inf] = nx + angle.cos() * 8.0;
            self.units.order_z[inf] = nz + angle.sin() * 8.0;
            deployed += 1;
        }
        self.units.cargo_count[trans] = 0;
        if deployed > 0 {
            self.sfx_flags |= SFX_AIRLIFT;
        }
        deployed
    }

    #[inline]
    fn has_ammo_for(&self,i:usize,target:UnitKind)->bool {
        self.units.ammo[i]>=1. || self.units.extra_ammo[i][0]>=1. ||
            (target==UnitKind::Tank && self.units.extra_ammo[i][1]>=1.)
    }

    #[inline]
    pub fn can_engage(&self, attacker: UnitKind, target: UnitKind) -> bool {
        self.weapon_range(attacker, target) > 0.0
    }

    #[inline]
    pub fn weapon_range(&self, attacker: UnitKind, target: UnitKind) -> f32 {
        if !target.accepts_damage_from(attacker as u8) { return 0.; }
        let st = attacker.stats();
        if target.is_air() {
            st.air_range
        } else {
            st.ground_range
        }
    }

    fn find_best_target(&self, i: usize) -> i32 {
        let kind = self.units.kind[i];
        let faction = self.units.faction[i];
        let ux = self.units.x[i];
        let uz = self.units.z[i];

        let mut best: i32 = -1;
        let mut best_score = f32::MAX;

        for j in 0..MAX_UNITS {
            if !self.units.alive[j]
                || self.units.faction[j] == faction
                || self.units.embarked_in[j] >= 0
            {
                continue;
            }
            // Strict Fog of War + Clear 3D Trajectory rule:
            // Units ONLY auto-target enemies they see AND have an unobstructed projectile trajectory to!
            if !self.unit_can_see_target(i, j) {
                continue;
            }
            let tkind = self.units.kind[j];
            if !self.has_ammo_for(i,tkind) || !self.can_engage(kind, tkind) {
                continue;
            }
            let range = self.weapon_range(kind, tkind);
            let aggro = if self.units.order[i] == OrderKind::AttackMove {
                range * 1.25
            } else {
                range
            };
            let dx = self.units.x[j] - ux;
            let dz = self.units.z[j] - uz;
            let d2 = dx * dx + dz * dz;
            if kind == UnitKind::Artillery && d2 < 65.0 * 65.0 {
                continue; // Artillery minimum safe firing range
            }
            if d2 <= aggro * aggro {
                // If stationary / idle and trajectory is blocked, skip this enemy so we pick an unblocked one (or hold fire)
                if d2 <= range * range && !self.has_clear_trajectory(i, j) && self.units.order[i] != OrderKind::AttackMove {
                    continue;
                }
                let mut priority = d2.sqrt();
                if kind == UnitKind::AntiAir && tkind.is_air() {
                    priority *= 0.45;
                } else if kind == UnitKind::AttackHeli && matches!(tkind, UnitKind::Tank | UnitKind::Artillery) {
                    priority *= 0.68;
                } else if kind == UnitKind::Artillery && matches!(tkind, UnitKind::AntiAir | UnitKind::Tank | UnitKind::Artillery) {
                    priority *= 0.72;
                } else if kind == UnitKind::Tank && tkind == UnitKind::Tank {
                    priority *= 0.78;
                }
                if priority < best_score {
                    best_score = priority;
                    best = j as i32;
                }
            }
        }
        best
    }

    /// Strict 3D projectile trajectory clearance test: returns `true` iff NO terrain hill,
    /// static map obstacle (bunker, hangar, rock boulder, pine tree), OR other unit blocks
    /// the projectile's actual 3D flight path from `attacker` to `target`.
    pub fn has_clear_trajectory(&self, attacker: usize, target: usize) -> bool {
        let kind = self.units.kind[attacker];
        let tkind = self.units.kind[target];
        let st = kind.stats();
        let is_air_target = tkind.is_air();

        let ax = self.units.x[attacker];
        let ay = self.units.y[attacker];
        let az = self.units.z[attacker];
        let tx = self.units.x[target];
        let ty = self.units.y[target] + tkind.center_height();
        let tz = self.units.z[target];

        let hdx = tx - ax;
        let hdz = tz - az;
        let horiz_dist = (hdx * hdx + hdz * hdz).sqrt().max(0.1);
        let dir_x = hdx / horiz_dist;
        let dir_z = hdz / horiz_dist;

        let muzzle_dist = match kind {
            UnitKind::Tank => 6.34,
            UnitKind::Artillery => 5.2,
            UnitKind::AntiAir => 3.44,
            UnitKind::AttackHeli => 4.2,
            UnitKind::TransportHeli => 2.5,
            UnitKind::Infantry => 1.15,
            _ => 2.2,
        };
        let ox = ax + dir_x * muzzle_dist;
        let oy = ay + match kind {
            UnitKind::Tank => 1.95,
            UnitKind::Artillery => 4.03,
            UnitKind::AntiAir => 2.84,
            UnitKind::AttackHeli => -0.8,
            UnitKind::TransportHeli => -0.4,
            UnitKind::Infantry => 1.2,
            _ => 1.8,
        };
        let oz = az + dir_z * muzzle_dist;

        // Compute exact flight vector & gravity matching `spawn_weapon_projectile`
        let is_arty = kind == UnitKind::Artillery;
        let is_sam = kind == UnitKind::AntiAir && is_air_target;
        let is_tank = kind == UnitKind::Tank;

        let dist3 = ((tx - ox).powi(2) + (ty - oy).powi(2) + (tz - oz).powi(2))
            .sqrt()
            .max(0.1);

        let (vx, vy, vz, grav, total_t) = if is_arty {
            let ft = (horiz_dist / 105.0).clamp(1.2, 4.2);
            let g = 28.0_f32;
            (
                (tx - ox) / ft,
                ((ty - oy) + 0.5 * g * ft * ft) / ft,
                (tz - oz) / ft,
                g,
                ft,
            )
        } else if is_sam {
            // Vertical-loft SAM: check launch corridor (first 32m) for overhead obstacles/trees/units
            let ft = (32.0 / st.proj_speed.max(60.0)).min(dist3 / st.proj_speed.max(60.0));
            (
                ((tx - ox) / dist3) * st.proj_speed,
                ((ty - oy) / dist3) * st.proj_speed + 78.0,
                ((tz - oz) / dist3) * st.proj_speed,
                0.0,
                ft,
            )
        } else {
            let ft = dist3 / st.proj_speed.max(40.0);
            let g = if is_tank { 9.8 } else { 0.0 };
            (
                (tx - ox) / ft,
                ((ty - oy) + 0.5 * g * ft * ft) / ft,
                (tz - oz) / ft,
                g,
                ft,
            )
        };

        // Pre-filter obstacles & live units inside the trajectory's XZ bounding box ONCE (15x faster!)
        let end_x = ox + vx * total_t;
        let end_z = oz + vz * total_t;
        let min_x = ox.min(end_x) - 18.0;
        let max_x = ox.max(end_x) + 18.0;
        let min_z = oz.min(end_z) - 18.0;
        let max_z = oz.max(end_z) + 18.0;

        let mut near_obs = [0usize; 24];
        let mut near_obs_len = 0usize;
        for (oi, obs) in self.obstacles[..self.obstacle_len].iter().enumerate() {
            // Occupied houses use the squad's cover multiplier.
            if obs.kind == 4.0 { continue; }
            if obs.x >= min_x && obs.x <= max_x && obs.z >= min_z && obs.z <= max_z {
                if near_obs_len < 24 {
                    near_obs[near_obs_len] = oi;
                    near_obs_len += 1;
                }
            }
        }

        let mut near_units = [0usize; 32];
        let mut near_units_len = 0usize;
        for u in 0..MAX_UNITS {
            if u == attacker
                || u == target
                || !self.units.alive[u]
                || !self.units.kind[u].accepts_damage_from(kind as u8)
                || self.units.embarked_in[u] >= 0
            {
                continue;
            }
            let ux = self.units.x[u];
            let uz = self.units.z[u];
            if ux >= min_x && ux <= max_x && uz >= min_z && uz <= max_z && near_units_len < 32 {
                near_units[near_units_len] = u;
                near_units_len += 1;
            }
        }

        let steps = ((horiz_dist / 8.5) as usize).clamp(4, 28);

        for s in 1..steps {
            let frac = (s as f32) / (steps as f32);
            let t = frac * total_t;
            let px = ox + vx * t;
            let py = oy + vy * t - 0.5 * grav * t * t;
            let pz = oz + vz * t;

            // 1. Terrain hill collision along trajectory
            if py <= self.ground_height(px, pz) + 0.35 {
                return false;
            }

            // 2. Static 3D map objects (HQ bunkers, hangars, rock boulders, pine trees)
            for k in 0..near_obs_len {
                let obs = &self.obstacles[near_obs[k]];
                let dx = px - obs.x;
                let dz = pz - obs.z;
                if dx * dx + dz * dz <= obs.radius * obs.radius && py <= obs.y + obs.height {
                    return false;
                }
            }

            // 3. Any other unit physically standing in the projectile's 3D trajectory!
            for k in 0..near_units_len {
                let u = near_units[k];
                let uk = self.units.kind[u];
                let ur = uk.stats().radius * 0.92;
                let dx = px - self.units.x[u];
                let dz = pz - self.units.z[u];
                if dx * dx + dz * dz <= ur * ur {
                    let uy = self.units.y[u];
                    let uh = match uk {
                        UnitKind::Infantry => 1.8,
                        UnitKind::AttackHeli | UnitKind::TransportHeli => 4.2,
                        UnitKind::Tank => 2.6,
                        _ => 3.9,
                    };
                    if py >= uy - 0.5 && py <= uy + uh {
                        return false;
                    }
                }
            }
        }
        true
    }

    /// Initiate a realistic weapon salvo (single 120mm cannon shell, 3-rocket heli salvo, 3-round rifle/30mm burst, or AA missile).
    fn trigger_weapon_salvo(&mut self, attacker: usize, target: usize, headless: bool) {
        let kind = self.units.kind[attacker];
        let tkind = self.units.kind[target];
        let st = kind.stats();
        let is_air_target = tkind.is_air();

        let (cd, extra_burst) = match kind {
            UnitKind::Tank => {
                self.units.recoil[attacker] = 1.0;
                (st.fire_cd, 0u8)
            }
            UnitKind::AttackHeli | UnitKind::Infantry => (st.fire_cd * 1.25, 2u8),
            UnitKind::Stryker | UnitKind::TransportHeli => (st.fire_cd * 1.15, 2u8), // 3-round door gun burst
            UnitKind::AntiAir => {
                if is_air_target {
                    (st.fire_cd, 3u8) // 1 SAM missile + 3 rapid 35mm flak bursts!
                } else {
                    (st.fire_cd * 1.1, 2u8) // 3-round 35mm ground self-defense burst
                }
            }
            UnitKind::Artillery => {
                self.units.movement_lock[attacker] = ARTILLERY_PAUSE;
                self.units.recoil[attacker] = 1.0;
                (st.fire_cd, 0u8) // Heavy 155mm high-arc howitzer shell
            }
            UnitKind::SupportVehicle => return,
        };

        self.units.cooldown[attacker] = cd;
        self.units.ammo[attacker] = (self.units.ammo[attacker] - 1.0).max(0.0);
        self.units.burst_left[attacker] = extra_burst;
        self.units.burst_timer[attacker] = 0.09;
        self.units.burst_target[attacker] = target as i16;

        self.spawn_weapon_projectile(attacker, target, Shot::Primary, headless);
    }

    fn spawn_weapon_projectile(&mut self, attacker: usize, target: usize, shot: Shot, headless: bool) -> bool {
        let is_followup = shot==Shot::Followup;
        let kind = self.units.kind[attacker];
        let tkind = self.units.kind[target];
        let st = kind.stats();
        let faction = self.units.faction[attacker];
        let is_air_target = tkind.is_air();

        let (dmg, proj_kind, homing, vs_armor, vs_air, spread) = match kind {
            UnitKind::Tank => {
                self.sfx_flags |= SFX_CANNON;
                (st.ground_dmg, 0u8, -1i16, 1.25, 0.5, 0.008)
            }
            UnitKind::AttackHeli if shot==Shot::Missile => {
                self.sfx_flags |= SFX_ROCKET;
                (missile_damage(), HELI_MISSILE, target as i16, 1., 1., 0.)
            }
            UnitKind::AttackHeli => {
                if !is_followup { self.sfx_flags |= SFX_ROCKET; }
                (st.ground_dmg * 0.42, 1u8, target as i16, 1.35, 1.0, 0.032)
            }
            UnitKind::Stryker | UnitKind::TransportHeli => {
                if !is_followup { self.sfx_flags |= SFX_RIFLE; }
                (st.ground_dmg * 0.40, 2u8, -1i16, 0.5, 0.8, 0.04)
            }
            UnitKind::Infantry => {
                if !is_followup { self.sfx_flags |= SFX_RIFLE; }
                (st.ground_dmg * 0.42, 2u8, -1i16, 0.45, 0.5, 0.032)
            }
            UnitKind::AntiAir => {
                if is_air_target {
                    if !is_followup {
                        // Lead shot = Homing Radar SAM Missile!
                        self.sfx_flags |= SFX_ROCKET;
                        (st.air_dmg * 0.62, 3u8, target as i16, 0.6, 1.45, 0.012)
                    } else {
                        // Follow-up shots = 35mm rapid AA flak tracers!
                        (st.air_dmg * 0.22, 5u8, target as i16, 0.5, 1.30, 0.024)
                    }
                } else {
                    if !is_followup { self.sfx_flags |= SFX_RIFLE; }
                    (st.ground_dmg * 0.45, 5u8, -1i16, 0.40, 1.0, 0.03)
                }
            }
            UnitKind::Artillery => {
                self.sfx_flags |= SFX_CANNON;
                (st.ground_dmg, 4u8, -1i16, 1.15, 0.5, 0.032)
            }
            UnitKind::SupportVehicle => return false,
        };

        let yaw_fire = if matches!(kind, UnitKind::Tank | UnitKind::Stryker | UnitKind::AntiAir | UnitKind::Artillery) {
            self.units.yaw[attacker] + self.units.turret_yaw[attacker]
        } else {
            self.units.yaw[attacker]
        };
        let muzzle_dist = match kind {
            UnitKind::Tank => 6.34,
            UnitKind::Artillery => 5.2,
            UnitKind::AntiAir => 3.44,
            UnitKind::AttackHeli => 4.2,
            UnitKind::TransportHeli => 2.5,
            UnitKind::Infantry => 1.15,
            _ => 2.2,
        };
        let side_off = if (kind == UnitKind::AttackHeli && proj_kind == 1) || (kind == UnitKind::AntiAir && proj_kind == 5) {
            if (self.units.burst_left[attacker] & 1) == 0 { 2.0 } else { -2.0 }
        } else {
            0.0
        };
        let fx = yaw_fire.cos();
        let fz = yaw_fire.sin();
        let rx = -fz;
        let rz = fx;

        let ox = self.units.x[attacker] + fx * muzzle_dist + rx * side_off;
        let oy = self.units.y[attacker] + match kind {
            UnitKind::Tank => 1.95,
            UnitKind::Artillery => 4.03,
            UnitKind::AntiAir => 2.84,
            UnitKind::AttackHeli => -0.8,
            UnitKind::TransportHeli => -0.4,
            UnitKind::Infantry => 1.2,
            _ => 1.8,
        };
        let oz = self.units.z[attacker] + fz * muzzle_dist + rz * side_off;

        let tx = self.units.x[target];
        let ty = self.units.y[target] + tkind.center_height();
        let tz = self.units.z[target];
        let horiz_dist = ((tx - ox).powi(2) + (tz - oz).powi(2)).sqrt().max(1.0);
        let dist = ((tx - ox).powi(2) + (ty - oy).powi(2) + (tz - oz).powi(2))
            .sqrt()
            .max(0.1);

        let (vx, vy, vz, ttl) = if proj_kind == 4 {
            // Dramatic high-arc 155mm indirect-fire Artillery parabolic trajectory over 1 km hills!
            let flight_t = (horiz_dist / 105.0).clamp(1.2, 4.2);
            let g = 28.0_f32;
            let jitter_x = self.rng.range(-spread, spread) * horiz_dist;
            let jitter_z = self.rng.range(-spread, spread) * horiz_dist;
            let aim_x = tx + self.units.vx[target] * flight_t * 0.45 + jitter_x - ox;
            let aim_z = tz + self.units.vz[target] * flight_t * 0.45 + jitter_z - oz;
            let aim_y = ty - oy;
            (
                aim_x / flight_t,
                (aim_y + 0.5 * g * flight_t * flight_t) / flight_t,
                aim_z / flight_t,
                flight_t + 1.2,
            )
        } else {
            let travel_t = (dist / st.proj_speed).min(2.2);
            let jitter_x = self.rng.range(-spread, spread) * dist;
            let jitter_z = self.rng.range(-spread, spread) * dist;
            let aim_x = tx + self.units.vx[target] * travel_t * 0.72 + jitter_x - ox;
            let grav_comp = if proj_kind == 0 { 0.5 * 9.8 * travel_t * travel_t } else { 0.0 };
            let aim_y = ty + grav_comp - oy;
            let aim_z = tz + self.units.vz[target] * travel_t * 0.72 + jitter_z - oz;
            let len = (aim_x * aim_x + aim_y * aim_y + aim_z * aim_z).sqrt().max(0.01);
            (
                (aim_x / len) * st.proj_speed,
                (aim_y / len) * st.proj_speed + if proj_kind == 3 { 78.0 } else { 0.0 },
                (aim_z / len) * st.proj_speed,
                3.8,
            )
        };

        // High-visibility muzzle flash + smoke puff
        if !headless {
            if kind == UnitKind::Tank && proj_kind == 0 {
                self.tank_muzzle_cloud(attacker);
            } else if proj_kind == 4 {
                let s_mult = 1.45;
                self.spawn_particle(ox, oy, oz, vx * 0.06, 2.2, vz * 0.06, 3.6 * s_mult, 8.5 * s_mult, 1.0, 0.85, 0.38, 0.22, 0.0);
                self.spawn_particle(ox, oy, oz, vx * 0.09, 3.6, vz * 0.09, 3.2 * s_mult, 8.0 * s_mult, 0.80, 0.78, 0.74, 0.70, -0.8);
            } else if matches!(proj_kind,1|3|HELI_MISSILE) {
                self.spawn_particle(ox, oy, oz, -vx * 0.08, 1.5, -vz * 0.08, 2.2, 6.0, 1.0, 0.75, 0.30, 0.24, -0.5);
                self.spawn_particle(ox, oy, oz, -vx * 0.05, 2.2, -vz * 0.05, 2.5, 5.5, 0.88, 0.90, 0.92, 0.65, -0.6);
            } else {
                self.spawn_particle(ox, oy, oz, vx * 0.03, 0.8, vz * 0.03, 1.4, 3.2, 0.75, 0.96, 1.0, 0.11, 0.0);
            }
        }

        for p in self.projectiles.iter_mut() {
            if !p.alive {
                *p = Projectile {
                    alive: true,
                    interception_checked: false,
                    faction,
                    source_record: self.record_id[attacker],
                    attacker_kind: kind as u8,
                    kind: proj_kind,
                    homing_target: homing,
                    x: ox,
                    y: oy,
                    z: oz,
                    vx,
                    vy,
                    vz,
                    damage: dmg,
                    splash: if proj_kind <= 1 || proj_kind == 4 { st.splash_radius } else if proj_kind == 3 { 8.0 } else { 0.0 },
                    ttl,
                    vs_armor_mult: vs_armor,
                    vs_air_mult: vs_air,
                };
                return true;
            }
        }
        false
    }

    fn step_projectiles(&mut self, dt: f32, headless: bool) {
        for idx in 0..MAX_PROJECTILES {
            if !self.projectiles[idx].alive {
                continue;
            }
            let mut p = self.projectiles[idx];
            p.ttl -= dt;
            if p.ttl <= 0.0 {
                self.projectiles[idx].alive = false;
                continue;
            }

            if p.homing_target >= 0 {
                let t = p.homing_target as usize;
                if self.units.alive[t] && self.units.embarked_in[t] < 0 {
                    let dx = self.units.x[t] - p.x;
                    let mut dy = (self.units.y[t] + 1.2) - p.y;
                    let dz = self.units.z[t] - p.z;
                    // SAM terrain-clearance loft: climb clear of ridges/hills before diving onto target
                    if p.kind == 3 {
                        let ahead_h = self.ground_height(p.x + p.vx * 0.15, p.z + p.vz * 0.15);
                        if p.y < ahead_h + 14.0 {
                            dy = dy.max((ahead_h + 24.0 - p.y) * 2.5);
                        }
                    }
                    let d = (dx * dx + dy * dy + dz * dz).sqrt().max(0.1);
                    let spd = (p.vx * p.vx + p.vy * p.vy + p.vz * p.vz).sqrt().max(40.0);
                    let turn = if p.kind == 3 { 10.5 } else { 3.2 };
                    p.vx = lerp(p.vx, (dx / d) * spd, (turn * dt).min(1.0));
                    p.vy = lerp(p.vy, (dy / d) * spd, (turn * dt).min(1.0));
                    p.vz = lerp(p.vz, (dz / d) * spd, (turn * dt).min(1.0));
                }
            } else if p.kind == 0 {
                p.vy -= 9.8 * dt;
            } else if p.kind == 4 {
                p.vy -= 28.0 * dt; // High-arc 155mm Artillery gravity!
            }

            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.z += p.vz * dt;

            // Keep the smoke trail narrow as the particles age.
            if !headless {
                if p.kind == 0 {
                    self.spawn_particle(p.x, p.y, p.z, 0.0, 0.6, 0.0, 0.48, 1.0, 0.92, 0.85, 0.72, 0.32, -0.2);
                } else if matches!(p.kind,1|HELI_MISSILE) {
                    self.spawn_particle(p.x, p.y, p.z, 0.0, 0.8, 0.0, 0.61, 1.45, 0.90, 0.88, 0.86, 0.55, -0.4);
                } else if p.kind == 3 {
                    self.spawn_particle(p.x, p.y, p.z, 0.0, 0.4, 0.0, 0.68, 1.35, 0.85, 0.96, 1.0, 0.78, -0.2);
                } else if p.kind == 4 {
                    // Dramatic sweeping 155mm Artillery smoke arc across the sky!
                    self.spawn_particle(p.x, p.y, p.z, 0.0, 0.5, 0.0, 0.83, 1.71, 0.96, 0.78, 0.52, 0.95, -0.3);
                }
            }

            // Direct hit check
            let mut hit_unit: i32 = -1;
            for u in 0..MAX_UNITS {
                if !self.units.alive[u]
                    || self.units.faction[u] == p.faction
                    || !self.units.kind[u].accepts_damage_from(p.attacker_kind)
                    || self.units.embarked_in[u] >= 0
                {
                    continue;
                }
                let r = self.units.kind[u].stats().radius + 2.2;
                let dx = self.units.x[u] - p.x;
                let dy = (self.units.y[u] + self.units.kind[u].center_height()) - p.y;
                let dz = self.units.z[u] - p.z;
                if dx * dx + dy * dy + dz * dz <= r * r {
                    hit_unit = u as i32;
                    break;
                }
            }

            let gy = self.ground_height(p.x, p.z);
            let mut hit_obstacle = p.y <= gy;
            if !hit_obstacle {
                for obs in &self.obstacles[..self.obstacle_len] {
                    if obs.kind == 4.0 { continue; }
                    let dx = p.x - obs.x;
                    let dz = p.z - obs.z;
                    if dx * dx + dz * dz <= obs.radius * obs.radius && p.y <= obs.y + obs.height {
                        hit_obstacle = true;
                        break;
                    }
                }
            }
            if hit_unit >= 0 || hit_obstacle {
                if !headless && p.kind == 4 {
                    self.artillery_impact(p.x, gy, p.z);
                }
                self.projectiles[idx].alive = false;
                let p_spd3 = (p.vx * p.vx + p.vy * p.vy + p.vz * p.vz).sqrt().max(1.0);
                let top_attack = p.kind == 4 || (-p.vy / p_spd3) > 0.58;
                if p.splash > 0.1 {
                    self.apply_splash_damage(
                        p.source_record,
                        p.x,
                        p.y,
                        p.z,
                        -p.vx,
                        -p.vz,
                        top_attack,
                        hit_unit,
                        p.faction,
                        p.attacker_kind,
                        p.damage,
                        p.splash,
                        p.vs_armor_mult,
                        p.vs_air_mult,
                        headless,
                    );
                    self.damage_buildings(p.x,p.y,p.z,p.splash);
                    if !headless {
                        let exp_scale = if p.kind == 4 { 1.85 } else if p.kind == 0 { 1.15 } else { 0.80 };
                        self.spawn_explosion(p.x, p.y.max(gy), p.z, exp_scale);
                    }
                } else if hit_unit >= 0 {
                    self.credit_damage(
                        p.source_record, hit_unit as usize,
                        p.faction,
                        p.attacker_kind,
                        p.damage,
                        p.vs_armor_mult,
                        p.vs_air_mult,
                        -p.vx,
                        -p.vz,
                        top_attack,
                        headless,
                    );
                    if !headless {
                        if matches!(p.kind,3|HELI_MISSILE) {
                            self.spawn_explosion(p.x, p.y, p.z, 0.95);
                        } else {
                            self.spawn_particle(p.x, p.y, p.z, 0.0, 3.0, 0.0, 1.3, 3.5, 1.0, 0.84, 0.35, 0.20, 6.0);
                        }
                    }
                } else if !headless {
                    // Ground dirt puff for missed bullets
                    self.spawn_particle(p.x, gy + 0.5, p.z, 0.0, 3.5, 0.0, 1.4, 3.5, 0.55, 0.50, 0.42, 0.32, 6.0);
                }
            } else {
                self.projectiles[idx] = p;
            }
        }
    }

    /// Compute Tank directional hull armor damage multiplier from incoming vector `(inc_x, inc_z)`
    /// (pointing from Tank toward attacker/impact) and `top_attack` (plunging artillery / steep air dive).
    /// Returns `(multiplier, zone_id)` where `0 = Front (0.45x)`, `1 = Side (1.0x)`, `2 = Rear (1.75x)`, `3 = Top (1.45x)`.
    #[inline]
    pub fn tank_directional_armor_mult(
        &self,
        u: usize,
        inc_x: f32,
        inc_z: f32,
        top_attack: bool,
    ) -> (f32, u8) {
        if top_attack {
            return (TANK_ARMOR_TOP_MULT, 3);
        }
        let len = (inc_x * inc_x + inc_z * inc_z).sqrt();
        if len < 0.001 {
            return (TANK_ARMOR_SIDE_MULT, 1);
        }
        let yaw = self.units.yaw[u];
        let fwd_x = yaw.cos();
        let fwd_z = yaw.sin();
        let dot = (fwd_x * inc_x + fwd_z * inc_z) / len;
        if dot >= 0.5 {
            (TANK_ARMOR_FRONT_MULT, 0) // Front glacis (±60°): heavy composite resistance
        } else if dot <= -0.5 {
            (TANK_ARMOR_REAR_MULT, 2)  // Rear engine deck (±60°): thin armor, critical damage
        } else {
            (TANK_ARMOR_SIDE_MULT, 1)  // Left / Right side hull (60°..120°): standard resistance
        }
    }

    fn apply_splash_damage(
        &mut self,
        source: usize,
        x: f32,
        y: f32,
        z: f32,
        proj_inc_x: f32,
        proj_inc_z: f32,
        top_attack: bool,
        direct_hit_unit: i32,
        attacker_faction: u8,
        attacker_kind: u8,
        base_dmg: f32,
        radius: f32,
        vs_armor: f32,
        vs_air: f32,
        headless: bool,
    ) {
        for u in 0..MAX_UNITS {
            if !self.units.alive[u]
                || self.units.faction[u] == attacker_faction
                || self.units.embarked_in[u] >= 0
            {
                continue;
            }
            let dx = self.units.x[u] - x;
            let dy = (self.units.y[u] + self.units.kind[u].center_height()) - y;
            let dz = self.units.z[u] - z;
            let d = (dx * dx + dy * dy + dz * dz).sqrt();
            if d <= radius + self.units.kind[u].stats().radius {
                let falloff = (1.0 - (d / (radius + 4.0))).clamp(0.35, 1.0);
                let horiz_d2 = dx * dx + dz * dz;
                let (inc_x, inc_z) = if u as i32 == direct_hit_unit || horiz_d2 < 2.5 * 2.5 {
                    (proj_inc_x, proj_inc_z)
                } else {
                    (-dx, -dz) // vector from unit toward blast origin
                };
                self.credit_damage(
                    source, u,
                    attacker_faction,
                    attacker_kind,
                    base_dmg * falloff,
                    vs_armor,
                    vs_air,
                    inc_x,
                    inc_z,
                    top_attack,
                    headless,
                );
            }
        }
    }

    fn credit_damage(&mut self, source: usize, u: usize, faction: u8, kind: u8, dmg: f32,
        armor: f32, air: f32, dx: f32, dz: f32, top: bool, headless: bool) {
        if !self.units.alive[u] { return; }
        let before = self.units.hp[u];
        self.damage_unit(u,faction,kind,dmg,armor,air,dx,dz,top,headless);
        let lost = (before-self.units.hp[u].max(0.)).max(0.);
        if lost>0. && faction!=self.units.faction[u] && self.units.kind[u]==UnitKind::Tank {
            let j=self.records[source][0] as usize;
            let direction=if self.record_id[j]==source && self.units.alive[j] && self.observes(u,j) {
                Some((self.units.z[j]-self.units.z[u]).atan2(self.units.x[j]-self.units.x[u]))
            } else if dx!=0. || dz!=0. { Some((-dz).atan2(-dx)) } else { None };
            self.units.facing_source[u]=direction.map(|yaw|(source,yaw));
        }
        self.records[source][4] += lost;
        if before > 0. && self.units.hp[u] <= 0. { self.records[source][6] += 1.; }
    }

    fn credit_destroyed(&mut self, victim: usize, attacker: u8) {
        if self.units.alive[victim] && attacker <= FACTION_RED && self.units.faction[victim] != attacker {
            let value = self.units.kind[victim].stats().cost * kill_reward();
            let balance = &mut self.requisition[attacker as usize];
            *balance += value;
        }
    }

    pub fn damage_unit(
        &mut self,
        u: usize,
        attacker_faction: u8,
        attacker_kind: u8,
        dmg: f32,
        vs_armor: f32,
        vs_air: f32,
        inc_x: f32,
        inc_z: f32,
        top_attack: bool,
        headless: bool,
    ) {
        if !self.units.alive[u] {
            return;
        }
        let kind = self.units.kind[u];
        if !kind.accepts_damage_from(attacker_kind) { return; }
        let mut tank_hit_zone = 1u8;
        let mult = match kind {
            UnitKind::Tank => {
                let (dir_mult, zone) = self.tank_directional_armor_mult(u, inc_x, inc_z, top_attack);
                tank_hit_zone = zone;
                let source_mult = if attacker_kind == UnitKind::Artillery as u8 {
                    TANK_ARTILLERY_MULT
                } else { 1. };
                vs_armor * dir_mult * source_mult
            }
            UnitKind::Infantry if self.entrances[u].is_some() => 1.0 / building_bonus(),
            UnitKind::AttackHeli | UnitKind::TransportHeli => vs_air,
            _ => 1.0,
        };
        let cover = if self.forest_cover(self.units.x[u],self.units.z[u]) {0.5} else {1.};
        let applied = dmg * mult * cover;
        if applied > 0. { self.units.last_damage[u] = Some(self.tick); }
        self.records[self.record_id[u]][5] += applied.clamp(0.,self.units.hp[u].max(0.));
        self.units.hp[u] -= applied;
        self.units.hit_flash[u] = 1.0;

        // Visual armor feedback on Tanks: blue-white front ricochet sparks vs intense red-gold rear/top criticals
        if !headless && kind == UnitKind::Tank {
            let ux = self.units.x[u];
            let uy = self.units.y[u] + 2.8;
            let uz = self.units.z[u];
            if tank_hit_zone == 0 {
                // Front composite armor deflection glint
                self.spawn_particle(ux, uy, uz, 0.0, 5.5, 0.0, 2.4, 5.0, 0.68, 0.90, 1.0, 0.24, 4.0);
            } else if tank_hit_zone >= 2 {
                // Rear / Top critical penetration flare
                self.spawn_particle(ux, uy + 0.6, uz, 0.0, 7.0, 0.0, 3.6, 8.0, 1.0, 0.28, 0.12, 0.38, 2.0);
            }
        }

        if attacker_faction == FACTION_BLUE && attacker_kind == UnitKind::AttackHeli as u8 {
            self.blue_heli_damage += applied;
        }

        if self.units.hp[u] <= 0.0 {
            if attacker_faction == FACTION_BLUE
                && attacker_kind == UnitKind::AttackHeli as u8
                && matches!(
                    kind,
                    UnitKind::Tank
                        | UnitKind::SupportVehicle
                        | UnitKind::AttackHeli
                        | UnitKind::AntiAir
                        | UnitKind::Artillery
                )
            {
                self.blue_heli_armor_kills += 1;
            }
            let ux = self.units.x[u];
            let uy = self.units.y[u];
            let uz = self.units.z[u];
            self.credit_destroyed(u, attacker_faction);
            self.units.alive[u] = false;
            self.units.selected[u] = false;
            if kind.is_transport() {
                for k in 0..(self.units.cargo_count[u] as usize) {
                    let s = self.units.cargo_slots[u][k];
                    if s >= 0 {
                        self.credit_destroyed(s as usize, attacker_faction);
                        self.units.alive[s as usize] = false;
                    }
                    self.units.cargo_slots[u][k] = -1;
                }
                self.units.cargo_count[u] = 0;
            }
            if !headless {
                // Independent of reusable unit slots and excluded from training worlds.
                let wreck = RenderUnit {
                    x:ux,y:uy,z:uz,yaw:self.units.yaw[u],pitch:self.units.pitch[u],
                    anim_yaw:if kind.is_air(){self.units.rotor_angle[u]}else{self.units.turret_yaw[u]},
                    kind:kind as u8 as f32, faction:self.units.faction[u] as f32,
                    unit_id:-1.,ground_y:self.ground_height(ux,uz),cargo:self.match_time,
                    ..Default::default()
                };
                let at=self.wrecks.partition_point(|w| w.kind<=wreck.kind);
                self.wrecks.insert(at,wreck);
                let scale = match kind {
                    UnitKind::Tank | UnitKind::TransportHeli | UnitKind::Artillery => 1.85,
                    UnitKind::AttackHeli | UnitKind::SupportVehicle | UnitKind::Stryker | UnitKind::AntiAir => 1.5,
                    UnitKind::Infantry => 0.9,
                };
                self.spawn_explosion(ux, uy, uz, scale);
            }
        }
    }

    fn step_particles(&mut self, dt: f32) {
        for pt in self.particles.iter_mut() {
            if !pt.alive {
                continue;
            }
            pt.life -= dt;
            if pt.life <= 0.0 {
                pt.alive = false;
                continue;
            }
            pt.vy -= pt.gravity * dt;
            pt.x += pt.vx * dt;
            pt.y += pt.vy * dt;
            pt.z += pt.vz * dt;
            pt.size = (pt.size + pt.grow * dt).max(0.1);
        }
    }

    fn step_zones_and_scoring(&mut self, dt: f32) {
        let mut blue_held = 0u32;
        let mut red_held = 0u32;

        for zi in 0..NUM_ZONES {
            let zx = self.zones[zi].x;
            let zz = self.zones[zi].z;
            let r2 = self.zones[zi].radius * self.zones[zi].radius;

            let mut blue_pow = 0.0_f32;
            let mut red_pow = 0.0_f32;

            for u in 0..MAX_UNITS {
                if !self.units.alive[u]
                    || self.units.embarked_in[u] >= 0
                    || self.units.order[u] == OrderKind::LeaveBattle
                {
                    continue;
                }
                let dx = self.units.x[u] - zx;
                let dz = self.units.z[u] - zz;
                if dx * dx + dz * dz <= r2 {
                    let p = self.units.kind[u].stats().cap_power;
                    if self.units.faction[u] == FACTION_BLUE {
                        blue_pow += p;
                    } else {
                        red_pow += p;
                    }
                }
            }

            let contesting = blue_pow > 0.0 && red_pow > 0.0;
            self.zones[zi].contesting = contesting;

            let net = blue_pow - red_pow;
            let delta = (net * 0.065).clamp(-0.35, 0.35);
            self.zones[zi].rate = delta;

            if net.abs() > 0.05 {
                let prev_owner = self.zones[zi].owner;
                self.zones[zi].progress = (self.zones[zi].progress + delta * dt).clamp(-1.0, 1.0);

                if self.zones[zi].progress >= 1.0 {
                    self.zones[zi].owner = FACTION_BLUE as i8;
                } else if self.zones[zi].progress <= -1.0 {
                    self.zones[zi].owner = FACTION_RED as i8;
                } else if (prev_owner == FACTION_BLUE as i8 && self.zones[zi].progress <= 0.0)
                    || (prev_owner == FACTION_RED as i8 && self.zones[zi].progress >= 0.0)
                {
                    self.zones[zi].owner = -1;
                }

                if self.zones[zi].owner != prev_owner && self.zones[zi].owner >= 0 {
                    self.captures[self.zones[zi].owner as usize] += 1;
                    self.sfx_flags |= SFX_CAPTURE;
                }
            }

            if self.zones[zi].owner == FACTION_BLUE as i8 {
                blue_held += 1;
            } else if self.zones[zi].owner == FACTION_RED as i8 {
                red_held += 1;
            }
        }

        self.score_rate[0] = blue_held as f32;
        self.score_rate[1] = red_held as f32;

        self.score[0] = (self.score[0] + self.score_rate[0] * dt).min(victory_points());
        self.score[1] = (self.score[1] + self.score_rate[1] * dt).min(victory_points());

        // Preserve fractional CP across ticks without rounding away small deposits.
        let income = base_income() * dt;
        for side in 0..2 {
            let old = self.requisition[side];
            if old >= 600. { self.income_remainder[side] = 0.; continue; }
            let deposit = income + self.income_remainder[side];
            let next = (old + deposit).min(600.);
            self.income_remainder[side] = if next >= 600. { 0. } else { deposit - (next - old) };
            self.requisition[side] = next;
        }

        if self.ignore_match_end { return; }
        if blue_held == NUM_ZONES as u32 {
            self.winner = FACTION_BLUE as i8;
            self.win_reason = 1;
            self.sfx_flags |= SFX_VICTORY;
        } else if red_held == NUM_ZONES as u32 {
            self.winner = FACTION_RED as i8;
            self.win_reason = 1;
            self.sfx_flags |= SFX_VICTORY;
        } else if self.score[0] >= victory_points() {
            self.winner = FACTION_BLUE as i8;
            self.win_reason = 2;
            self.sfx_flags |= SFX_VICTORY;
        } else if self.score[1] >= victory_points() {
            self.winner = FACTION_RED as i8;
            self.win_reason = 2;
            self.sfx_flags |= SFX_VICTORY;
        } else if match_minutes() > 0.0 && self.tick >= (match_minutes() * 3600.0) as u32 {
            self.winner = if self.score[0] > self.score[1] { 0 }
                else if self.score[1] > self.score[0] { 1 } else { 2 };
            self.win_reason = 3;
            self.sfx_flags |= SFX_VICTORY;
        }
    }
}

#[cfg(test)]
mod arcade_tests {
    use super::*;

    #[test]
    fn interception_rolls_once_per_shell_in_live_and_training_games() {
        let row = UnitKind::AntiAir as usize;
        assert_eq!(interception_percent(), 20.);
        for headless in [false, true] {
            let mut w = World::new(63);
            w.units.alive.fill(false);
            for i in 0..3 {
                w.units.alive[i] = true;
                w.units.kind[i] = UnitKind::AntiAir;
                w.units.faction[i] = FACTION_BLUE;
                w.units.x[i] = 0.;
                w.units.y[i] = 0.;
                w.units.z[i] = 0.;
                w.units.ammo[i] = 10000.;
            }
            let shell = Projectile { alive: true, faction: FACTION_RED, kind: 4, y: 40.,
                ..Projectile::default() };
            for percent in [0., 100., 20.] {
                sim_setting(row, 17, percent);
                let count = if percent == 20. { 5000 } else { 1 };
                let mut hits = 0;
                w.interceptions.clear();
                for _ in 0..count {
                    w.projectiles[0] = shell;
                    w.tick += 8;
                    w.step_aa_cram_interception(headless);
                    let survived = w.projectiles[0].alive;
                    hits += (!survived) as usize;
                    w.tick += 8;
                    w.step_aa_cram_interception(headless);
                    assert_eq!(w.projectiles[0].alive, survived);
                }
                if percent == 20. {
                    assert!((900..=1100).contains(&hits), "{hits} of {count}");
                } else {
                    assert_eq!(hits, (percent == 100.) as usize);
                }
                assert_eq!(w.interceptions.len(), if headless { 0 } else { hits });
            }
        }
    }

    #[test]
    fn only_mobile_aa_can_target_or_damage_helicopters() {
        for headless in [false, true] {
            for heli in [UnitKind::AttackHeli, UnitKind::TransportHeli] {
                let mut w = World::new(41);
                w.units.alive.fill(false);
                let target = w.spawn_unit(heli, FACTION_RED, 0., 0.).unwrap();
                let hp = w.units.hp[target];
                for k in 0..8 {
                    let kind = UnitKind::from_u8(k).unwrap();
                    if kind == UnitKind::AntiAir { continue; }
                    let i = w.spawn_unit(kind, FACTION_BLUE, 40., 0.).unwrap();
                    w.update_fog_of_war(false);
                    assert!(!w.can_engage(kind, heli));
                    assert_eq!(w.find_best_target(i), -1);
                    w.damage_unit(target, FACTION_BLUE, k, 1000., 1., 1., 0., 0., false, headless);
                    w.apply_splash_damage(w.record_id[i], 0., w.units.y[target], 0., 0., 0., true,
                        -1, FACTION_BLUE, k, 1000., 24., 1., 1., headless);
                    assert_eq!(w.units.hp[target], hp);
                    assert_eq!(w.recent_hit(target), 0.);
                    assert_eq!(w.records[w.record_id[i]][4], 0.);
                    w.units.alive[i] = false;
                }
                let aa = w.spawn_unit(UnitKind::AntiAir, FACTION_BLUE, 40., 0.).unwrap();
                w.update_fog_of_war(false);
                assert_eq!(w.find_best_target(aa), target as i32);
                w.damage_unit(target, FACTION_BLUE, UnitKind::AntiAir as u8, 1000., 1., 1., 0., 0., false, headless);
                assert!(!w.units.alive[target]);
            }
        }
    }

    #[test]
    fn artillery_reduction_applies_once_to_tanks_only() {
        let damage = |kind:UnitKind, headless:bool| {
            let mut w=World::new(41);
            w.units.alive.fill(false);
            let source=w.spawn_unit(kind,FACTION_RED,120.,0.).unwrap();
            let direct=w.spawn_unit(UnitKind::Tank,FACTION_BLUE,0.,0.).unwrap();
            let nearby=w.spawn_unit(UnitKind::Tank,FACTION_BLUE,16.,0.).unwrap();
            let other=w.spawn_unit(UnitKind::Stryker,FACTION_BLUE,-16.,0.).unwrap();
            let ids=[direct,nearby,other];
            let before=ids.map(|i|w.units.hp[i]);
            w.apply_splash_damage(w.record_id[source],0.,w.units.y[direct],0.,1.,0.,true,
                direct as i32,FACTION_RED,kind as u8,100.,24.,1.,1.,headless);
            ids.map(|i|w.records[w.record_id[i]][5]).into_iter().enumerate()
                .for_each(|(j,n)|assert!((before[j]-w.units.hp[ids[j]]-n).abs()<0.001));
            ids.map(|i|w.records[w.record_id[i]][5])
        };
        for headless in [false,true] {
            let base=damage(UnitKind::AttackHeli,headless);
            let arty=damage(UnitKind::Artillery,headless);
            assert!(base.iter().all(|&hp|hp>0.));
            for i in [0,1] {assert!((arty[i]*2.-base[i]).abs()<0.001);}
            assert_eq!(arty[2],base[2]);
        }
    }

    #[test]
    fn helicopter_missile_pool_is_independent_and_tank_only() {
        assert_eq!(missile_damage(),240.);
        for headless in [false,true] {
            let damage=if headless {150.} else {240.};
            sim_setting(1,19,damage);
            let mut w=World::new(41);
            w.units.alive.fill(false);
            let i=w.spawn_unit(UnitKind::AttackHeli,FACTION_BLUE,0.,0.).unwrap();
            let cap=w.units.extra_ammo[i][1];
            assert_eq!(cap,4.);
            w.units.ammo[i]=0.;
            w.units.extra_ammo[i][0]=0.;
            w.spawn_unit(UnitKind::Infantry,FACTION_RED,20.,0.).unwrap();
            w.update_fog_of_war(false);
            w.step_units(DT,headless);
            assert_eq!(w.units.extra_ammo[i][1],cap);
            assert!(!w.units.engaged[i]);
            let t=w.spawn_unit(UnitKind::Tank,FACTION_RED,45.,0.).unwrap();
            w.update_fog_of_war(false);
            w.step_units(DT,headless);
            assert_eq!(w.units.extra_ammo[i][1],cap-1.);
            assert!(w.projectiles.iter().any(|p|p.alive && p.kind==HELI_MISSILE && p.homing_target==t as i16 && p.damage==damage));
            let hp=w.units.hp[t];
            for _ in 0..90 {w.step_projectiles(DT,headless);}
            assert!(w.units.hp[t]<hp);
            w.step_units(DT,headless);
            assert_eq!(w.units.extra_ammo[i][1],cap-1.);
            w.units.extra_ammo[i][1]=0.;
            w.units.extra_cd[i][1]=0.;
            w.step_units(DT,headless);
            assert!(!w.units.engaged[i]);
            assert!(!w.projectiles.iter().any(|p|p.alive && p.kind==HELI_MISSILE));
        }
        sim_setting(1,19,240.);
    }

    #[test]
    fn independent_attacks_and_refill() {
        for kind in [UnitKind::Tank, UnitKind::AttackHeli] {
            let mut w = World::new(41);
            w.units.alive.fill(false);
            let i = w.spawn_unit(kind, FACTION_BLUE, 0., 0.).unwrap();
            let t = w.spawn_unit(UnitKind::Tank, FACTION_RED, 25., 0.).unwrap();
            let st = kind.stats();
            w.units.cooldown[i] = 0.;
            w.update_fog_of_war(false);
            w.step_units(0.02, true);
            assert_eq!(w.units.ammo[i], st.max_ammo - 1.);
            assert_eq!(w.units.extra_ammo[i], st.extra_capacity.map(|n| (n - 1.).max(0.)));
            assert!(w.units.hp[t] < UnitKind::Tank.stats().max_hp);
            w.units.ammo[i] = 0.;
            w.units.extra_cd[i][0] = 0.;
            w.step_units(0.02, true);
            assert_eq!(w.units.extra_ammo[i][0], st.extra_capacity[0] - 2.);
            assert_eq!(w.units.extra_ammo[i][1], (st.extra_capacity[1]-1.).max(0.));
            assert_eq!(w.units.refill(i, st, 1.), 1.);
            w.units.refill(i, st, 100.);
            assert_eq!(w.units.extra_ammo[i], st.extra_capacity);
            assert_eq!(w.units.ammo[i], st.max_ammo);
        }
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;
    #[test]
    fn credit_economy() {
        let mut w = World::new(47);
        w.units.alive.fill(false);
        let z = w.zones[1];
        let i = w.spawn_unit(UnitKind::Infantry,0,z.x,z.z).unwrap();
        w.zones[1].progress=0.9999;
        for _ in 0..60 { w.step_zones_and_scoring(DT); }
        assert_eq!(w.captures,[1,0]);
        assert_eq!(w.requisition,[263.,263.]);
        let hit = |w: &mut World, id, side| w.damage_unit(id,side,0,10000.,1.,1.,0.,0.,false,true);
        hit(&mut w,i,1);
        hit(&mut w,i,1);
        assert_eq!(w.requisition[1],263.+UnitKind::Infantry.stats().cost*0.25);
        let j=w.spawn_unit(UnitKind::Infantry,0,z.x,z.z).unwrap();
        hit(&mut w,j,0);
        assert_eq!(w.requisition[0],263.);
        let k=w.spawn_unit(UnitKind::Tank,1,z.x,z.z).unwrap();
        w.requisition[0]=599.;
        hit(&mut w,k,0);
        w.step_zones_and_scoring(DT);
        assert_eq!(w.requisition[0],599.+UnitKind::Tank.stats().cost*0.25);
    }
    #[test]
    fn capture_only_on_completed_ownership_change() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let z=w.zones[1];
        let i=w.spawn_unit(UnitKind::Infantry,0,z.x,z.z).unwrap();
        w.zones[1].progress=0.9999;
        w.step_zones_and_scoring(DT);
        assert_eq!(w.captures,[1,0]);
        for _ in 0..120 {w.step_zones_and_scoring(DT);}
        assert_eq!(w.captures,[1,0]);
        w.units.faction[i]=1;
        w.zones[1].progress=0.0001;
        w.step_zones_and_scoring(DT);
        assert_eq!(w.captures,[1,0]);
        w.zones[1].progress=-0.9999;
        w.step_zones_and_scoring(DT);
        assert_eq!(w.captures,[1,1]);
        w.reset_in_place(47);
        assert_eq!(w.captures,[0,0]);
    }
}

#[cfg(test)]
mod record_tests {
    use super::*;
    #[test]
    fn attack_move_keeps_tank_route_past_tree_and_house() {
        for (x,z,gx,gz) in [(-106.73,62.889,16.422,20.778),(-53.196,30.12,17.415,19.032)] {
            let mut w=World::new(2079691247);
            w.units.alive.fill(false);
            let i=w.spawn_unit(UnitKind::Tank,0,x,z).unwrap();
            let j=w.spawn_unit(UnitKind::Infantry,1,x+180.,z).unwrap();
            w.units.order[i]=OrderKind::AttackMove;
            w.units.order_x[i]=gx;
            w.units.order_z[i]=gz;
            w.units.cooldown[i]=99.;
            w.units.extra_cd[i]=[99.;2];
            w.units.cooldown[j]=99.;
            for step in 0..900 {
                w.tick+=1;
                w.units.alive[j]=step%120<60;
                w.spotted_by[0][j]=w.units.alive[j];
                w.step_units(DT,false);
                if let Some(goal)=w.heading_goal[i] {
                    assert_eq!(goal,(gx,gz));
                }
            }
            assert!(w.units.x[i]>x+15., "stalled at {},{}",w.units.x[i],w.units.z[i]);
        }
    }

    #[test]
    fn tracked_artillery_pivots_before_changing_direction() {
        let mut w=World::new(2081986057);
        w.units.alive.fill(false);
        let i=w.spawn_unit(UnitKind::Artillery,0,0.,0.).unwrap();
        let (x,z)=(w.units.x[i],w.units.z[i]);
        w.units.yaw[i]=(-14_f32).to_radians();
        w.units.order[i]=OrderKind::Move;
        w.units.order_x[i]=x;
        w.units.order_z[i]=z-25.;
        let mut moved=false;
        for frame in 0..900 {
            w.step_units(DT,true);
            let (s,c)=w.units.yaw[i].sin_cos();
            let across=w.units.vz[i]*c-w.units.vx[i]*s;
            assert!(across.abs()<0.0001);
            if frame==0 {assert_eq!((w.units.x[i],w.units.z[i]),(x,z));}
            if !moved && w.units.speed_kmh[i]>0. {
                assert!(s < -0.999);
            }
            moved |= w.units.z[i]<z-1.;
        }
        assert!(moved);
    }

    #[test]
    fn adjacent_tanks_resume_route_near_house() {
        let mut w=World::new(2079151643);
        w.units.alive.fill(false);
        let mut pair=Vec::new();
        for (x,z,yaw,gx,gz) in [(-49.387,25.656,-35.723_f32,-4.887,8.74),
                                (-58.328,24.79,-51.381,-0.271,10.728)] {
            let i=w.spawn_unit(UnitKind::Tank,0,x,z).unwrap();
            w.units.x[i]=x;
            w.units.z[i]=z;
            w.units.yaw[i]=yaw.to_radians();
            w.units.order[i]=OrderKind::AttackMove;
            w.units.order_x[i]=gx;
            w.units.order_z[i]=gz;
            pair.push(i);
        }
        for _ in 0..600 {
            w.tick+=1;
            w.step_units(DT,true);
            for &i in &pair {
                assert!(w.terrain.free((w.units.x[i],w.units.z[i]),UnitKind::Tank.stats().radius));
            }
        }
        for i in pair {
            assert!(w.units.x[i]>-40., "stalled at {}, {}",w.units.x[i],w.units.z[i]);
        }
    }

    #[test]
    fn tank_turns_to_last_hit_and_retains_move() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let i=w.spawn_unit(UnitKind::Tank,0,0.,0.).unwrap();
        let j=w.spawn_unit(UnitKind::Infantry,1,0.,40.).unwrap();
        w.units.yaw[i]=0.;
        w.units.order[i]=OrderKind::Move;
        w.units.order_x[i]=60.;
        w.units.order_z[i]=0.;
        w.units.cooldown[j]=99.;
        w.units.cooldown[i]=99.;
        w.credit_damage(w.record_id[j],i,1,3,1.,1.,1.,0.,-1.,false,true);
        w.step_units(DT,true);
        assert!(w.units.yaw[i]>0. && w.units.yaw[i]<=UnitKind::Tank.stats().turn_rate*DT+0.0001);
        for _ in 0..200 { w.step_units(DT,true); }
        assert!((w.units.yaw[i]-std::f32::consts::FRAC_PI_2).abs()<0.01);
        assert_eq!(w.units.order[i],OrderKind::Move);
        w.tick+=301;
        w.step_units(DT,true);
        assert!(w.units.yaw[i]<std::f32::consts::FRAC_PI_2);
    }
    #[test]
    fn delayed_credit_is_per_spawn_and_capped_by_hp() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let source=w.spawn_unit(UnitKind::Infantry,0,0.,0.).unwrap();
        let victim=w.spawn_unit(UnitKind::Infantry,1,20.,0.).unwrap();
        let original=w.record_id[source];
        w.units.alive[source]=false;
        let new=w.spawn_unit(UnitKind::Infantry,0,0.,0.).unwrap();
        assert_eq!(source,new);
        w.units.hp[victim]=7.;
        for _ in 0..2 {
            w.credit_damage(original,victim,0,3,100.,1.,1.,0.,0.,false,true);
        }
        assert_eq!(w.records[original][4],7.);
        assert_eq!(w.records[original][6],1.);
        assert_eq!(w.records[w.record_id[victim]][5],7.);
        assert_eq!(&w.records[w.record_id[new]][4..],&[0.,0.,0.]);
    }
    #[test]
    fn hq_return_before_first_exit_sells_once_and_protects_reused_slot() {
        for headless in [false, true] {
            let mut w = World::new(2126107031);
            w.units.alive.fill(false);
            for side in [FACTION_BLUE, FACTION_RED] {
                let (x,z) = World::hq_pos(side);
                let kind = UnitKind::Artillery;
                let sign = if side == FACTION_BLUE { 1. } else { -1. };
                let i = w.spawn_unit(kind,side,x+sign*36.,z).unwrap();
                let truck = w.spawn_unit(UnitKind::SupportVehicle,side,x+sign*50.,z).unwrap();
                let before = w.requisition[side as usize];
                assert!(!w.left_hq[i]);
                w.units.ammo[i] = 2.;
                w.units.order[i] = OrderKind::ResupplyAt;
                w.units.target_id[i] = truck as i16;
                w.buy_back_returns(headless);
                assert!(w.units.alive[i]);
                assert_eq!(w.units.effective_order(i),OrderKind::ResupplyAt);
                w.units.target_id[i] = -1;
                (w.units.order_x[i],w.units.order_z[i]) = (x,z);
                assert_eq!(w.units.effective_order(i),OrderKind::LeaveBattle);
                w.step_units(DT,headless);
                assert!(!w.units.alive[i]);
                assert!(w.units.alive[truck]);
                let new = w.spawn_unit(kind,side,x+sign*36.,z).unwrap();
                assert_eq!(new,i);
                w.buy_back_returns(headless);
                assert!(w.units.alive[new]);
                assert_eq!(w.requisition[side as usize],before+kind.stats().cost/3.);
                assert!(w.wrecks.is_empty());
            }
        }
    }

    #[test]
    fn hq_buys_back_once_without_servicing_new_units() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        for side in [0,1] {
            let (x,z)=World::hq_pos(side);
            let u=w.spawn_unit(UnitKind::Tank,side,x,z).unwrap();
            w.units.ammo[u]=0.;
            w.units.hp[u]=42.;
            let before=w.requisition[side as usize];
            for _ in 0..60 {w.buy_back_returns(true);w.step_logistics(DT,true);}
            assert!(w.units.alive[u]);
            assert_eq!((w.units.ammo[u],w.units.hp[u]),(0.,42.));
            w.units.x[u]=0.;
            w.buy_back_returns(true);
            w.units.x[u]=x;
            w.buy_back_returns(true);
            w.buy_back_returns(true);
            assert!(!w.units.alive[u]);
            assert_eq!(w.requisition[side as usize],before+UnitKind::Tank.stats().cost/3.);
            assert!(w.wrecks.is_empty());
        }
    }

    #[test]
    fn returning_transport_includes_passengers() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let t=w.spawn_unit(UnitKind::TransportHeli,0,0.,0.).unwrap();
        let u=w.spawn_unit(UnitKind::Infantry,0,0.,0.).unwrap();
        assert!(w.embark_unit(u,t));
        let before=w.requisition[0];
        w.units.x[t]=-385.;
        w.buy_back_returns(false);
        assert!(!w.units.alive[t] && !w.units.alive[u]);
        assert_eq!(w.units.embarked_in[u],-1);
        assert!((w.requisition[0]-before-(UnitKind::TransportHeli.stats().cost+UnitKind::Infantry.stats().cost)/3.).abs()<0.001);
    }
}

#[cfg(test)]
mod impact_tests {
    use super::*;
    #[test]
    fn ten_stages_release_occupants_and_reset_on_same_seed() {
        let mut w=World::new(7);
        w.units.alive.fill(false);
        let id=w.buildings[0];
        let o=w.obstacles[id];
        let u=w.spawn_unit(UnitKind::Infantry,0,o.x,o.z).unwrap();
        w.units.x[u]=o.x;
        w.units.z[u]=o.z;
        w.entrances[u]=Some((o.x-13.,o.z));
        w.damage_buildings(o.x,o.y+40.,o.z,2.);
        assert_eq!(w.building_stages[id],0);
        for n in 1..=11 {
            w.projectiles[0]=Projectile{alive:true,kind:4,ttl:2.,homing_target:-1,
                x:o.x,y:w.ground_height(o.x,o.z),z:o.z,splash:3.,..Default::default()};
            w.step_projectiles(DT,n%2==0);
            assert_eq!(w.building_stages[id],n.min(10));
            assert_eq!(w.standing_house(o.x,o.z).is_some(),n<10);
            assert_eq!(w.entrances[u].is_some(),n<10);
        }
        assert_eq!(w.units.x[u],o.x-13.);
        w.reset_in_place(7);
        assert_eq!(w.building_stages[id],0);
        assert!(w.standing_house(o.x,o.z).is_some());
    }

    #[test]
    fn artillery_marks_persist_until_reset() {
        let mut w=World::new(7);
        w.units.alive.fill(false);
        for (kind,headless) in [(4,false),(4,false),(0,false),(4,true)] {
            w.projectiles[0]=Projectile{alive:true,kind,ttl:2.,homing_target:-1,
                x:17.,y:w.ground_height(17.,25.),z:25.,splash:3.,..Default::default()};
            w.step_projectiles(DT,headless);
        }
        assert_eq!(w.craters.len(),2);
        assert_eq!(w.craters[0][1],crate::math::terrain_height(17.,25.));
        assert!(w.craters[1][1] < w.craters[0][1]-1.);
        for _ in 0..600 {w.step_particles(DT);}
        assert_eq!(w.craters.len(),2);
        w.reset_in_place(8);
        assert!(w.craters.is_empty());
    }
}
