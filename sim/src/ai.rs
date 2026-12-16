use crate::state::*;

// Shared by live matches and training. Apply only to automatic purchases.
pub(crate) struct PurchasePolicy {
    infantry: u32,
    tanks: u32,
    support: u32,
    artillery: u32,
}

impl PurchasePolicy {
    pub fn new(counts: &[u32; NUM_UNIT_KINDS]) -> Self {
        Self {
            infantry: counts[UnitKind::Infantry as usize],
            tanks: counts[UnitKind::Tank as usize],
            support: counts[UnitKind::SupportVehicle as usize],
            artillery: counts[UnitKind::Artillery as usize],
        }
    }

    pub fn opening(&self, world: &World, faction: u8, scores: Option<&[f32]>) -> Option<UnitKind> {
        if self.infantry+self.tanks >= NUM_ZONES as u32 { return None; }
        let mut options = [UnitKind::Infantry, UnitKind::Tank];
        // Prefer a mix, but accept either when the preset or balance limits choices.
        if self.tanks < self.infantry || (self.tanks == self.infantry &&
            scores.is_some_and(|s| s[UnitKind::Tank as usize] > s[UnitKind::Infantry as usize])) {
            options.swap(0,1);
        }
        let credits = world.requisition[faction as usize];
        options.into_iter().find(|k| {
            let extra = if *k == UnitKind::Infantry { world.infantry_ride(faction).extra_cost() } else { 0. };
            k.stats().cap_power > 0. && k.stats().cost + extra <= credits
        })
    }

    pub fn allows(&self, kind: UnitKind) -> bool {
        let limit = (self.infantry+self.tanks) / NUM_ZONES as u32;
        match kind {
            UnitKind::SupportVehicle => self.support < limit,
            UnitKind::Artillery => self.artillery < limit,
            _ => true,
        }
    }
}

impl World {
    // First buy is a one-time order. Then fill the first missing category,
    // reserving credits on failure. None returns control to the commander.
    pub(crate) fn priority_purchase(&mut self, faction:u8, counts:&[u32;NUM_UNIT_KINDS]) -> Option<i32> {
        let side=faction as usize;
        let team=&self.matchup.as_ref()?[side];
        let first=team.first_buy.filter(|_| !self.opening_bought[side]);
        let kind=first.or_else(||team.always_one.iter().flatten().copied()
            .find(|&kind|counts[kind as usize]==0))?;
        if self.try_produce_unit(faction,kind)<0 {return Some(-1);}
        if first.is_some() {self.opening_bought[side]=true;}
        Some(kind as i32)
    }

    pub(crate) fn production_counts(&self, faction: u8) -> [u32;NUM_UNIT_KINDS] {
        let mut counts = [0u32; NUM_UNIT_KINDS];
        for i in 0..MAX_UNITS {
            if self.units.alive[i]
                && self.units.faction[i] == faction
                && self.units.order[i] != OrderKind::LeaveBattle
            {
                counts[self.units.kind[i] as usize] += 1;
            }
        }
        counts
    }

    pub fn assign_pickup(&mut self, i:usize, range:f32) {
        let faction = self.units.faction[i];
        let mut best = None;
        let mut distance = range;
        for u in 0..MAX_UNITS {
            if !self.units.alive[u] || self.units.faction[u]!=faction || self.units.kind[u]!=UnitKind::Infantry
                || self.units.embarked_in[u]>=0 || self.manual_path[u] {continue;}
            let (x,z)=(self.units.x[u],self.units.z[u]);
            let d=(x-self.units.x[i]).hypot(z-self.units.z[i]);
            if d>=distance || self.zones.iter().any(|zone|(zone.x-x).hypot(zone.z-z)<zone.radius) {continue;}
            if (0..MAX_UNITS).any(|j| self.units.alive[j] && self.units.order[j]==OrderKind::PickupInfantry
                && self.units.target_id[j]==u as i16) {continue;}
            best=Some(u);
            distance=d;
        }
        if let Some(u)=best {
            self.units.order[i]=OrderKind::PickupInfantry;
            self.units.target_id[i]=u as i16;
        } else {
            // Spread waiting transports over separate pads behind HQ, clear of new arrivals.
            let rank=(0..i).filter(|&j|self.units.alive[j] && self.units.faction[j]==faction &&
                self.units.kind[j]==UnitKind::TransportHeli).count();
            let (hx,_)=Self::hq_pos(faction);
            let x=hx+hx.signum()*(20.+(rank/11%4) as f32*22.);
            let z=[0.,24.,-24.,48.,-48.,72.,-72.,96.,-96.,120.,-120.][rank%11];
            self.units.target_id[i]=-1;
            self.units.order[i]=if (x-self.units.x[i]).hypot(z-self.units.z[i])>8. {OrderKind::Move} else {OrderKind::Idle};
            self.units.order_x[i]=x;
            self.units.order_z[i]=z;
        }
    }

    pub fn service_need(&self, truck: usize, u: usize) -> Option<f32> {
        if truck == u || !self.units.alive[u] || self.units.embarked_in[u] >= 0
            || self.units.faction[u] != self.units.faction[truck]
            || self.units.order[u] == OrderKind::LeaveBattle { return None; }
        let kind = self.units.kind[u];
        let st = kind.stats();
        let mut need = 0.;
        if repair_rate() > 0. && self.units.hp[u] < st.max_hp - 0.5 {
            need += (1. - self.units.hp[u] / st.max_hp) * 1.4;
        }
        if kind != UnitKind::SupportVehicle && refill_rate() > 0. {
            need += (1. - self.units.lowest_pool(u, st)) * 1.8;
        }
        (need > 0.).then_some(need)
    }

    // Prefer an existing transfer, then nearby waiting customers and explicit requests.
    pub fn dispatch_support(&mut self, truck: usize) -> bool {
        if self.units.ammo[truck] <= 0.05 { return false; }
        let mut best = None;
        let mut priority = f32::NEG_INFINITY;
        for u in 0..MAX_UNITS {
            let Some(need) = self.service_need(truck, u) else { continue; };
            let request = self.units.order[u] == OrderKind::ResupplyAt && self.units.target_id[u] == truck as i16;
            let waiting = self.units.vx[u] == 0. && self.units.vz[u] == 0.;
            let distance = (self.units.x[u]-self.units.x[truck]).hypot(self.units.z[u]-self.units.z[truck]);
            let nearby = distance <= support_radius();
            if !request && !waiting { continue; }
            if self.units.kind[u] == UnitKind::SupportVehicle && !nearby { continue; }
            let current = self.servicing[truck] == Some((u,self.spawn_tick[u]));
            let score = need - distance * 0.001 + if nearby && current { 20. }
                else if nearby { 12. } else if request { 6. } else { 0. };
            if score > priority {
                best = Some((u,nearby));
                priority = score;
            }
        }
        let Some((u,nearby)) = best else { return false; };
        self.units.target_id[truck] = u as i16;
        self.units.order[truck] = if nearby { OrderKind::Idle } else { OrderKind::Move };
        self.units.order_x[truck] = self.units.x[u];
        self.units.order_z[truck] = self.units.z[u];
        true
    }

    /// Combined-arms tactical AI tuned for the 1 km x 1 km hills theater.
    pub fn update_ai(&mut self, faction: u8, dt: f32) {
        let f = faction as usize;
        self.ai_timer[f] -= dt;
        if self.ai_timer[f] > 0.0 {
            return;
        }
        self.ai_timer[f] = 1.25;

        for seat in 0..self.commanders {
            self.seat=seat;
            self.update_seat(faction);
        }
        self.seat=0;
    }

    fn update_seat(&mut self,faction:u8) {
        let f=faction as usize;
        let team_nn = self.commander_mode(f) != 1;
        let purchase = if team_nn || !self.purchase_turn(faction) { -1 } else { self.ai_produce(faction) };

        let mut zone_priority = [0usize; NUM_ZONES];
        let mut zone_weights = [0.0_f32; NUM_ZONES];
        for z in 0..NUM_ZONES {
            zone_priority[z] = z;
            let owner = self.zones[z].owner;
            let mut w = if owner == faction as i8 {
                if self.zones[z].contesting { 2.5 } else { 0.45 }
            } else if owner < 0 {
                2.2
            } else {
                1.9
            };
            if z == 1 {
                w += 0.3;
            }
            if self.commanders>1 && z%self.commanders==self.seat { w+=0.5; }
            zone_weights[z] = w;
        }
        for a in 0..NUM_ZONES {
            for b in (a + 1)..NUM_ZONES {
                if zone_weights[zone_priority[b]] > zone_weights[zone_priority[a]] {
                    zone_priority.swap(a, b);
                }
            }
        }

        if !team_nn {
            self.log_orders(faction, [zone_priority[0], zone_priority[1]], None, purchase);
        }

        let mut support_ids = [0usize; 8];
        let mut support_len = 0usize;
        for i in 0..MAX_UNITS {
            if self.units.alive[i]
                && self.units.faction[i] == faction
                && self.units.kind[i] == UnitKind::SupportVehicle
                && self.units.order[i] != OrderKind::LeaveBattle
                && self.units.ammo[i] > 1.0
                && support_len < 8
            {
                support_ids[support_len] = i;
                support_len += 1;
            }
        }

        let mut pool = crate::allocation::Pool::new();
        let mut script_index = 0;
        for i in 0..MAX_UNITS {
            if !self.units.alive[i]
                || self.units.faction[i] != faction
                || self.unit_seat[i]!=self.seat
                || self.units.embarked_in[i] >= 0
                || self.manual_path[i]
                || self.units.order[i] == OrderKind::LeaveBattle
            {
                continue;
            }

            let kind = self.units.kind[i];
            if let Some(ctrl) = self.controller_override(i) {
                if ctrl.brain.is_some() { continue; }
            } else if faction == FACTION_BLUE && self.heli_nn_enabled && kind == self.pilot_kind {
                continue;
            } else if let Some(teams) = &self.matchup {
                let k = kind as usize;
                if teams[f].pilots[k].is_some() || (team_nn && !teams[f].scripted[k]) { continue; }
            } else if team_nn {
                continue;
            }
            let stats = kind.stats();

            if matches!(
                kind,
                UnitKind::Tank | UnitKind::AttackHeli | UnitKind::Infantry | UnitKind::AntiAir | UnitKind::Artillery
            ) {
                let needs_ammo = self.units.lowest_pool(i, stats) <= retreat_ammo();
                let needs_hp = self.units.hp[i] <= stats.max_hp * retreat_hp();
                if (needs_ammo || needs_hp) && self.units.order[i] != OrderKind::ResupplyAt {
                    let mut best_sup: i16 = -1;
                    let mut best_d2 = f32::MAX;
                    for s_idx in 0..support_len {
                        let s = support_ids[s_idx];
                        let dx = self.units.x[s] - self.units.x[i];
                        let dz = self.units.z[s] - self.units.z[i];
                        let d2 = dx * dx + dz * dz;
                        if d2 < best_d2 {
                            best_d2 = d2;
                            best_sup = s as i16;
                        }
                    }
                    self.units.order[i] = OrderKind::ResupplyAt;
                    self.units.target_id[i] = best_sup;
                    if best_sup < 0 {
                        let (hx, hz) = Self::hq_pos(faction);
                        self.units.order_x[i] = hx;
                        self.units.order_z[i] = hz;
                    }
                    continue;
                }
                if self.units.order[i] == OrderKind::ResupplyAt {
                    continue;
                }
            }

            match kind {
                UnitKind::SupportVehicle => {
                    if self.units.order[i] != OrderKind::LeaveBattle && !self.dispatch_support(i) && self.units.order[i]!=OrderKind::AttackMove {
                        self.units.order[i] = OrderKind::Idle;
                        self.units.target_id[i] = -1;
                    }
                }
                UnitKind::TransportHeli | UnitKind::Stryker => {
                    if self.units.cargo_count[i] > 0 {
                        if self.units.unload_ticks[i]>0 { continue; }
                        if self.controller_override(i).is_none()
                            && !self.matchup.as_ref().is_some_and(|teams| teams[f].scripted[kind as usize])
                        {
                            pool.add(i);
                        } else if self.units.order[i] != OrderKind::UnloadAt {
                            let z = zone_priority[0];
                            self.zone_assignment[i] = z as u8;
                            self.units.order[i] = OrderKind::UnloadAt;
                            self.units.order_x[i] = self.zones[z].x + self.rng.range(-18.0, 18.0);
                            self.units.order_z[i] = self.zones[z].z + self.rng.range(-18.0, 18.0);
                        }
                    } else if matches!(self.units.order[i],OrderKind::Idle|OrderKind::Move|OrderKind::AttackMove) {
                        self.assign_pickup(i,340.);
                    }
                }
                UnitKind::Tank | UnitKind::AttackHeli | UnitKind::Infantry => {
                    // Keep independent scripts out of the commander's quotas.
                    if self.controller_override(i).is_some()
                        || self.matchup.as_ref().is_some_and(|teams| teams[f].scripted[kind as usize])
                    {
                        if self.units.order[i] == OrderKind::Idle {
                            let z = zone_priority[script_index % NUM_ZONES];
                            script_index += 1;
                            self.units.order[i] = OrderKind::AttackMove;
                            let spread = if kind == UnitKind::AttackHeli { 38. } else { 24. };
                            self.units.order_x[i] = self.zones[z].x + self.rng.range(-spread, spread);
                            self.units.order_z[i] = self.zones[z].z + self.rng.range(-spread, spread);
                        }
                    } else {
                        pool.add(i);
                    }
                }
                UnitKind::AntiAir => {
                    // Position Mobile AA slightly behind the main contested zone to screen skies & C-RAM artillery!
                    if self.zone_assignment[i] as usize != zone_priority[0] {
                        let z = zone_priority[0];
                        self.zone_assignment[i] = z as u8;
                        let dir = if faction == FACTION_BLUE { -1.0 } else { 1.0 };
                        self.units.order[i] = OrderKind::AttackMove;
                        self.units.order_x[i] = crate::math::clamp_world(self.zones[z].x + dir * 75.0 + self.rng.range(-20.0, 20.0));
                        self.units.order_z[i] = crate::math::clamp_world(self.zones[z].z + self.rng.range(-35.0, 35.0));
                    }
                }
                UnitKind::Artillery => {
                    // Hold fire-support ridge ~260m behind priority objective to rain 155mm indirect fire!
                    if self.zone_assignment[i] as usize != zone_priority[0] {
                        let z = zone_priority[0];
                        self.zone_assignment[i] = z as u8;
                        let dir = if faction == FACTION_BLUE { -1.0 } else { 1.0 };
                        self.units.order[i] = OrderKind::AttackMove;
                        self.units.order_x[i] = crate::math::clamp_world(self.zones[z].x + dir * 255.0 + self.rng.range(-25.0, 25.0));
                        self.units.order_z[i] = crate::math::clamp_world(self.zones[z].z + self.rng.range(-45.0, 45.0));
                    }
                }
            }
        }
        pool.dispatch(self, &zone_priority, &zone_weights, 0.);
    }

    fn ai_produce(&mut self, faction: u8) -> i32 {
        let counts = self.production_counts(faction);
        if let Some(purchase)=self.priority_purchase(faction,&counts) {return purchase;}
        if self.count_faction_units(faction) >= faction_limit() - 4 {
            return -1;
        }
        let policy = PurchasePolicy::new(&counts);
        let desired = if let Some(kind) = policy.opening(self, faction, None) {
            kind
        } else if policy.allows(UnitKind::SupportVehicle) && counts[UnitKind::SupportVehicle as usize] < 2 {
            UnitKind::SupportVehicle
        } else if counts[UnitKind::AntiAir as usize] < 2 {
            UnitKind::AntiAir
        } else if counts[UnitKind::Infantry as usize] < 5 {
            UnitKind::Infantry
        } else if counts[UnitKind::Tank as usize] < 4 {
            UnitKind::Tank
        } else if policy.allows(UnitKind::Artillery) && counts[UnitKind::Artillery as usize] < 2 {
            UnitKind::Artillery
        } else if counts[UnitKind::AttackHeli as usize] < 3 {
            UnitKind::AttackHeli
        } else if counts[UnitKind::Stryker as usize] == 0 {
            UnitKind::Stryker
        } else if counts[UnitKind::TransportHeli as usize] < 2 {
            UnitKind::TransportHeli
        } else {
            match (self.rng.next_u64() % 6) as u8 {
                0 => UnitKind::Tank,
                1 => UnitKind::AttackHeli,
                2 => UnitKind::Infantry,
                3 => UnitKind::AntiAir,
                4 => UnitKind::Artillery,
                _ => UnitKind::SupportVehicle,
            }
        };
        let desired = if policy.allows(desired) { desired } else { UnitKind::Infantry };
        if self.try_produce_unit(faction, desired) >= 0 { desired as i32 } else { -1 }
    }
}

#[cfg(test)]
mod purchase_tests {
    use super::*;

    #[test]
    fn training_minimums_follow_the_opening_and_replace_losses() {
        use UnitKind::*;
        let mut w = World::new(21);
        w.matchup = Some(Box::default());
        w.matchup.as_mut().unwrap()[0].commander = Some(w.cmd_brain);
        for team in w.matchup.as_mut().unwrap().iter_mut() {
            team.first_buy = Some(Infantry);
            team.always_one = [Some(Stryker), Some(AntiAir), Some(SupportVehicle)];
        }
        for seed in [21, 37] {
            w.reset_evaluation(seed);
            w.units.alive.fill(false);
            w.ai_blue_enabled = true;
            w.requisition = [1500.; 2];
            // One neural and one scripted commander, each with a starting AA.
            for side in [0, 1] {
                w.spawn_unit(AntiAir, side, if side==0 {-320.} else {320.}, 0.).unwrap();
            }
            for (until,kind) in [(30,Infantry),(100,Stryker),(170,SupportVehicle)] {
                while w.tick<until {w.step_headless();}
                for side in [0, 1] {
                    let counts=w.production_counts(side);
                    assert_eq!(counts[kind as usize],1);
                    assert_eq!(counts[AntiAir as usize],1);
                }
            }
            for i in 0..MAX_UNITS {
                if w.units.alive[i] && w.units.kind[i]==Stryker {w.units.alive[i]=false;}
            }
            w.requisition=[0.;2];
            for _ in 0..90 {w.step_headless();}
            for side in [0, 1] {
                assert_eq!(w.production_counts(side)[Stryker as usize],0);
            }
            w.requisition=[Stryker.stats().cost;2];
            for _ in 0..90 {w.step_headless();}
            for side in [0, 1] {
                let counts=w.production_counts(side);
                assert_eq!(counts[Stryker as usize],1);
                assert!(w.requisition[side as usize]<Stryker.stats().cost);
                assert_eq!(w.priority_purchase(side,&counts),None);
            }
        }
    }
}

#[cfg(test)]
mod service_tests {
    use super::*;
    #[test]
    fn base_pickups_are_unique_and_recheck_waiting_orders() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let a=w.spawn_unit(UnitKind::TransportHeli,0,-340.,0.).unwrap();
        let b=w.spawn_unit(UnitKind::TransportHeli,0,-340.,20.).unwrap();
        w.assign_pickup(a,360.);
        w.assign_pickup(b,360.);
        assert_ne!(w.units.order_z[a],w.units.order_z[b]);
        let squad=w.spawn_unit(UnitKind::Infantry,0,-333.,0.).unwrap();
        w.requisition=[0.;2];
        w.ai_blue_enabled=true;
        w.ai_timer[0]=0.;
        w.update_ai(0,DT);
        assert_eq!(w.units.target_id[a],squad as i16);
        assert_ne!(w.units.target_id[b],squad as i16);
    }
    #[test]
    fn automated_trucks_park_and_refill_for_both_teams() {
        for faction in [FACTION_BLUE, FACTION_RED] {
            for neural in [false,true] {
                let mut w = World::new(47);
                w.units.alive.fill(false);
                w.requisition = [0.;2];
                w.ai_blue_enabled = true;
                w.matchup = Some(Box::default());
                if neural { w.matchup.as_mut().unwrap()[faction as usize].commander = Some(w.cmd_brain); }
                let s = w.spawn_unit(UnitKind::SupportVehicle,faction,-30.,0.).unwrap();
                let u = w.spawn_unit(UnitKind::Tank,faction,0.,0.).unwrap();
                w.manual_path[u] = true;
                w.units.ammo[u] = 1.;
                let mut moved = false;
                let mut served = false;
                // Prevent newly purchased units from consuming the refill during this longer test.
                for _ in 0..2100 {
                    w.requisition = [0.;2];
                    let before = w.units.ammo[u];
                    w.step();
                    moved |= w.units.speed_kmh[s]>0.;
                    if w.units.ammo[u]>before {
                        assert_eq!(w.units.speed_kmh[s],0.);
                        assert_eq!(w.units.speed_kmh[u],0.);
                        served=true;
                    }
                }
                assert!(moved && served);
                assert_eq!(w.units.ammo[u],UnitKind::Tank.stats().max_ammo);
                assert_eq!(w.units.order[s],OrderKind::Idle);
            }
        }
    }
}
