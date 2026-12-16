use crate::math::{Rng, MAP_HALF};
use crate::state::*;

impl World {
    pub fn local_counts(&self, u: usize) -> [usize;3] {
        let units = &self.units;
        let mut counts = [0;3]; // direct, nearby friendly, directly visible ahead
        if u >= MAX_UNITS || !units.alive[u] || units.embarked_in[u] >= 0 { return counts; }
        let (sin,cos) = units.yaw[u].sin_cos();
        for j in 0..MAX_UNITS {
            if j == u || !units.alive[j] || units.embarked_in[j] >= 0 { continue; }
            let dx = units.x[j]-units.x[u];
            let dz = units.z[j]-units.z[u];
            if units.faction[j] == units.faction[u] {
                if dx*dx+dz*dz <= 100.*100. { counts[1]+=1; }
            } else if self.observes(u,j) {
                counts[0]+=1;
                if dx*cos+dz*sin > 0. { counts[2]+=1; }
            }
        }
        counts
    }
    pub fn direct_count(&self, u: usize) -> usize { self.local_counts(u)[0] }

    pub fn recent_hit(&self, u: usize) -> f32 {
        self.units.last_damage[u].map_or(0., |last| {
            let ticks = self.tick.wrapping_sub(last);
            (1. - ticks as f32 / (5. / DT).round()).max(0.)
        })
    }

    fn sight_inputs(&self, u: usize) -> [f32;3] {
        self.local_counts(u).map(|n| n as f32 / (n as f32 + 4.))
    }
}

pub const NN_INPUTS: usize = 20;
pub const NN_MAX_HIDDEN: usize = 16;
pub const NN_OUTPUTS: usize = 6;
/// Maximum size of the 20 → 16 → 6 network.
pub const NN_MAX_WEIGHTS: usize =
    NN_INPUTS * NN_MAX_HIDDEN + NN_MAX_HIDDEN + NN_MAX_HIDDEN * NN_OUTPUTS + NN_OUTPUTS;

#[derive(Clone, Copy)]
pub struct HeliBrain {
    pub hidden: usize,
    pub weights: [f32; NN_MAX_WEIGHTS],
}

impl HeliBrain {
    pub fn weight_count(hidden: usize) -> usize {
        let h = hidden.clamp(4, NN_MAX_HIDDEN);
        NN_INPUTS * h + h + h * NN_OUTPUTS + NN_OUTPUTS
    }

    pub fn new_random(hidden: usize, rng: &mut Rng) -> Self {
        let h = hidden.clamp(4, NN_MAX_HIDDEN);
        let mut weights = [0.0_f32; NN_MAX_WEIGHTS];
        // Xavier-like small initialization for smooth tanh gradients
        let scale1 = (2.0 / (NN_INPUTS + h) as f32).sqrt();
        let scale2 = (2.0 / (h + NN_OUTPUTS) as f32).sqrt();
        let w1_end = NN_INPUTS * h;
        let b1_end = w1_end + h;
        let w2_end = b1_end + h * NN_OUTPUTS;
        let b2_end = w2_end + NN_OUTPUTS;

        for i in 0..w1_end {
            weights[i] = rng.range(-scale1, scale1);
        }
        for i in w1_end..b1_end {
            weights[i] = rng.range(-0.15, 0.15);
        }
        for i in b1_end..w2_end {
            weights[i] = rng.range(-scale2, scale2);
        }
        for i in w2_end..b2_end {
            weights[i] = rng.range(-0.15, 0.15);
        }
        Self { hidden: h, weights }
    }

    pub fn mutate(&mut self, rng: &mut Rng, rate: f32, sigma: f32) {
        let count = Self::weight_count(self.hidden);
        for i in 0..count {
            if rng.next_f32() < rate {
                // Approximate Gaussian perturbation via Irwin-Hall sum of 3 uniforms
                let g = (rng.next_f32() + rng.next_f32() + rng.next_f32() - 1.5) * 1.15;
                self.weights[i] = (self.weights[i] + g * sigma).clamp(-4.5, 4.5);
            }
        }
    }

    pub fn crossover(a: &Self, b: &Self, rng: &mut Rng) -> Self {
        let mut child = *a;
        let count = Self::weight_count(a.hidden);
        for i in 0..count {
            if rng.next_f32() < 0.5 {
                child.weights[i] = b.weights[i];
            } else if rng.next_f32() < 0.2 {
                child.weights[i] = 0.5 * (a.weights[i] + b.weights[i]);
            }
        }
        child
    }

    /// Zero-allocation forward pass: 20 -> H (tanh) -> 6 (tanh).
    #[inline]
    pub fn forward(
        &self,
        inputs: &[f32; NN_INPUTS],
        hidden_out: &mut [f32; NN_MAX_HIDDEN],
        outputs: &mut [f32; NN_OUTPUTS],
    ) {
        let h = self.hidden.clamp(4, NN_MAX_HIDDEN);
        let b1_off = NN_INPUTS * h;
        let w2_off = b1_off + h;
        let b2_off = w2_off + h * NN_OUTPUTS;

        for j in 0..h {
            let mut sum = self.weights[b1_off + j];
            let row = j * NN_INPUTS;
            for i in 0..NN_INPUTS {
                sum += inputs[i] * self.weights[row + i];
            }
            hidden_out[j] = sum.tanh();
        }

        for k in 0..NN_OUTPUTS {
            let mut sum = self.weights[b2_off + k];
            let row = w2_off + k * h;
            for j in 0..h {
                sum += hidden_out[j] * self.weights[row + j];
            }
            outputs[k] = sum.tanh();
        }
    }
}

/// Live neural telemetry snapshot exposed directly to JS for real-time NN visualization.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct NnTelemetry {
    pub enabled: f32,
    pub hidden_size: f32,
    pub weight_count: f32,
    pub inspected_unit_id: f32,
    pub inputs: [f32; NN_INPUTS],
    pub hidden: [f32; NN_MAX_HIDDEN],
    pub outputs: [f32; NN_OUTPUTS],
}

impl Default for NnTelemetry {
    fn default() -> Self {
        Self {
            enabled: 0.0,
            hidden_size: 12.0,
            weight_count: HeliBrain::weight_count(12) as f32,
            inspected_unit_id: -1.0,
            inputs: [0.0; NN_INPUTS],
            hidden: [0.0; NN_MAX_HIDDEN],
            outputs: [0.0; NN_OUTPUTS],
        }
    }
}

/// Extract 16 normalized tactical sensors for an Attack Helicopter at slot `u`.
/// Direction vectors are faction-symmetric (flipped along X for Red so any brain works on either side!).
pub fn sense_attack_heli(world: &World, u: usize) -> ([f32; NN_INPUTS], HeliContext) {
    let faction = world.units.faction[u];
    let dir_flip = if faction == FACTION_BLUE { 1.0_f32 } else { -1.0_f32 };
    let ux = world.units.x[u];
    let uz = world.units.z[u];
    let stats = UnitKind::AttackHeli.stats();

    let hp_ratio = (world.units.hp[u] / stats.max_hp).clamp(0.0, 1.0);
    let ammo_ratio = (world.units.lowest_pool(u, stats)).clamp(0.0, 1.0);

    // 1. Closest enemy ground armor (Tank or SupportVehicle)
    let mut best_armor_id: i32 = -1;
    let mut best_armor_d = 900.0_f32;
    let mut armor_dx = 0.0_f32;
    let mut armor_dz = 0.0_f32;

    // 2. Closest enemy Mobile AA + local AA threat density
    let mut best_aa_id: i32 = -1;
    let mut best_aa_d = 900.0_f32;
    let mut aa_dx = 0.0_f32;
    let mut aa_dz = 0.0_f32;
    let mut aa_count_near = 0.0_f32;

    // 3. Closest friendly Support Vehicle (or HQ depot) + friendly armor proximity
    let mut best_sup_id: i32 = -1;
    let mut best_sup_d = 900.0_f32;
    let mut sup_dx = 0.0_f32;
    let mut sup_dz = 0.0_f32;
    let mut friendly_ground_near = 0.0_f32;

    for j in 0..MAX_UNITS {
        if j == u || !world.units.alive[j] || world.units.embarked_in[j] >= 0 {
            continue;
        }
        let dx = world.units.x[j] - ux;
        let dz = world.units.z[j] - uz;
        let d = (dx * dx + dz * dz).sqrt().max(0.01);
        let k = world.units.kind[j];

        if world.units.faction[j] != faction {
            // Fog of War: Attack Helicopter NN only senses enemies spotted by its faction!
            if !world.spotted_by[faction as usize][j] {
                continue;
            }
            if matches!(k, UnitKind::Tank | UnitKind::SupportVehicle | UnitKind::Artillery) {
                // Prioritize exposed Artillery & Tanks
                let eff_d = if k == UnitKind::Artillery { d * 0.85 } else { d };
                if eff_d < best_armor_d {
                    best_armor_d = eff_d;
                    best_armor_id = j as i32;
                    armor_dx = dx / d;
                    armor_dz = dz / d;
                }
            }
            if k == UnitKind::AntiAir {
                // Keep Mobile AA's existing input scaling for saved networks.
                if d < 320.0 {
                    aa_count_near += 2.0;
                }
                let eff_aa_d = d * 0.72;
                if eff_aa_d < best_aa_d {
                    best_aa_d = eff_aa_d;
                    best_aa_id = j as i32;
                    aa_dx = dx / d;
                    aa_dz = dz / d;
                }
            }
        } else {
            if k == UnitKind::SupportVehicle
                && world.units.order[j] != OrderKind::LeaveBattle
                && world.units.ammo[j] > 2.0
                && d < best_sup_d
            {
                best_sup_d = d;
                best_sup_id = j as i32;
                sup_dx = dx / d;
                sup_dz = dz / d;
            }
            if matches!(k, UnitKind::Tank | UnitKind::Infantry) && d < 220.0 {
                friendly_ground_near += 1.0;
            }
        }
    }

    // Fallback support location = HQ depot
    if best_sup_id < 0 {
        let (hx, hz) = World::hq_pos(faction);
        let dx = hx - ux;
        let dz = hz - uz;
        best_sup_d = (dx * dx + dz * dz).sqrt().max(0.01);
        sup_dx = dx / best_sup_d;
        sup_dz = dz / best_sup_d;
    }

    // 4. Priority capture zone (unowned / contested closest)
    let mut best_z = 1usize;
    let mut best_z_score = f32::MAX;
    for zi in 0..NUM_ZONES {
        let z = &world.zones[zi];
        let d = ((z.x - ux).powi(2) + (z.z - uz).powi(2)).sqrt();
        let mult = if z.owner == faction as i8 && !z.contesting { 2.4 } else { 1.0 };
        if d * mult < best_z_score {
            best_z_score = d * mult;
            best_z = zi;
        }
    }
    let zdx = world.zones[best_z].x - ux;
    let zdz = world.zones[best_z].z - uz;
    let zd = (zdx * zdx + zdz * zdz).sqrt().max(0.01);

    let [direct, nearby, ahead] = world.sight_inputs(u);
    let inputs = [
        hp_ratio * 2.0 - 1.0,
        ammo_ratio * 2.0 - 1.0,
        armor_dx * dir_flip,
        armor_dz,
        (1.0 - (best_armor_d / 450.0).min(1.0)) * 2.0 - 1.0,
        aa_dx * dir_flip,
        aa_dz,
        (1.0 - (best_aa_d / 350.0).min(1.0)) * 2.0 - 1.0,
        sup_dx * dir_flip,
        sup_dz,
        (1.0 - (best_sup_d / 450.0).min(1.0)) * 2.0 - 1.0,
        (zdx / zd) * dir_flip,
        zdz / zd,
        (1.0 - (zd / 500.0).min(1.0)) * 2.0 - 1.0,
        (aa_count_near / 4.0).min(1.0) * 2.0 - 1.0,
        (friendly_ground_near / 4.0).min(1.0) * 2.0 - 1.0,
        direct, world.recent_hit(u), nearby, ahead,
    ];

    let ctx = HeliContext {
        dir_flip,
        best_armor_id,
        best_armor_d,
        best_aa_id,
        best_aa_d,
        aa_dx,
        aa_dz,
        best_sup_id,
        sup_dx,
        sup_dz,
        zone_x: world.zones[best_z].x,
        zone_z: world.zones[best_z].z,
    };

    (inputs, ctx)
}

pub struct HeliContext {
    pub dir_flip: f32,
    pub best_armor_id: i32,
    pub best_armor_d: f32,
    pub best_aa_id: i32,
    pub best_aa_d: f32,
    pub aa_dx: f32,
    pub aa_dz: f32,
    pub best_sup_id: i32,
    pub sup_dx: f32,
    pub sup_dz: f32,
    pub zone_x: f32,
    pub zone_z: f32,
}

/// Apply the 6 Attack Helicopter neural outputs to pilot steering, AA kiting, resupply breakoff & targeting.
pub fn apply_attack_heli_nn(world: &mut World, u: usize, brain: &HeliBrain, record_telemetry: bool) {
    if world.units.kind[u] != UnitKind::AttackHeli {
        navigate(world, u, brain, record_telemetry);
        return;
    }
    let (inputs, ctx) = sense_attack_heli(world, u);
    let mut hidden = [0.0_f32; NN_MAX_HIDDEN];
    let mut out = [0.0_f32; NN_OUTPUTS];
    brain.forward(&inputs, &mut hidden, &mut out);

    if record_telemetry {
        world.nn_telemetry.enabled = 1.0;
        world.nn_telemetry.hidden_size = brain.hidden as f32;
        world.nn_telemetry.weight_count = HeliBrain::weight_count(brain.hidden) as f32;
        world.nn_telemetry.inspected_unit_id = u as f32;
        world.nn_telemetry.inputs = inputs;
        world.nn_telemetry.hidden = hidden;
        world.nn_telemetry.outputs = out;
    }

    let move_x = out[0] * ctx.dir_flip;
    let move_z = out[1];
    let range_bias = out[2];                         // -1 = stand-off kite (~195m), +1 = close strike (~95m)
    let evade_aa = out[3] * 0.5 + 0.5;               // 0..1
    let resupply_urge = out[4] * 0.5 + 0.5;          // 0..1
    let armor_pref = out[5];                         // >0 prefers Tanks/Support, <0 hunts Mobile AA

    let ux = world.units.x[u];
    let uz = world.units.z[u];
    let stats = UnitKind::AttackHeli.stats();
    let ammo_ratio = world.units.lowest_pool(u, stats);
    let hp_ratio = world.units.hp[u] / stats.max_hp;

    // 1. Resupply / Repair Break-Off decision
    if (resupply_urge > 0.58 && (ammo_ratio < 0.55 || hp_ratio < 0.68)) || ammo_ratio < 0.08 {
        world.units.order[u] = OrderKind::ResupplyAt;
        world.units.target_id[u] = ctx.best_sup_id as i16;
        if ctx.best_sup_id < 0 {
            let (hx, hz) = World::hq_pos(world.units.faction[u]);
            world.units.order_x[u] = hx;
            world.units.order_z[u] = hz;
        }
        return;
    }

    // 2. Choose primary target guided by NN's armor_pref
    let primary_target = if armor_pref >= 0.0 {
        if ctx.best_armor_id >= 0 { ctx.best_armor_id } else { ctx.best_aa_id }
    } else if ctx.best_aa_id >= 0 {
        ctx.best_aa_id
    } else {
        ctx.best_armor_id
    };

    // 3. Compute tactical flight waypoint blending NN vector + stand-off orbit + AA evasion
    let (mut goal_x, mut goal_z) = if primary_target >= 0 {
        let t = primary_target as usize;
        let tx = world.units.x[t];
        let tz = world.units.z[t];
        let dx = ux - tx;
        let dz = uz - tz;
        let d = (dx * dx + dz * dz).sqrt().max(1.0);
        // Desired stand-off ring: 195m (kite) down to 105m (aggressive)
        let desired_r = 152.0 - range_bias * 46.0;
        let ring_x = tx + (dx / d) * desired_r;
        let ring_z = tz + (dz / d) * desired_r;
        // Blend stand-off ring with NN's directional flank vector
        (ring_x + move_x * 65.0, ring_z + move_z * 65.0)
    } else {
        // No immediate enemy nearby -> patrol toward priority zone + NN exploration offset
        (ctx.zone_x + move_x * 60.0, ctx.zone_z + move_z * 60.0)
    };

    // Mobile AA evasion
    if ctx.best_aa_id >= 0 && ctx.best_aa_d < 245.0 {
        let urgency = ((245.0 - ctx.best_aa_d) / 245.0) * evade_aa;
        // Push away + strafe perpendicular
        goal_x -= ctx.aa_dx * urgency * 130.0 - ctx.aa_dz * urgency * 55.0;
        goal_z -= ctx.aa_dz * urgency * 130.0 + ctx.aa_dx * urgency * 55.0;
    }

    world.units.order[u] = OrderKind::Move;
    world.units.order_x[u] = crate::math::clamp_world(goal_x);
    world.units.order_z[u] = crate::math::clamp_world(goal_z);
    world.units.target_id[u] = primary_target as i16;
}

// Unit navigation learns how to approach and hold the central game objective.
fn navigate(w: &mut World, u: usize, brain: &HeliBrain, record: bool) {
    if w.units.order[u] == OrderKind::LeaveBattle { return; }
    let kind = w.units.kind[u];
    if kind.is_transport() && matches!(w.units.order[u], OrderKind::PickupInfantry | OrderKind::UnloadAt) {
        return;
    }
    let s = kind.stats();
    let sign = if w.units.faction[u] == FACTION_BLUE { 1. } else { -1. };
    let (x,z) = (w.units.x[u], w.units.z[u]);
    let zone = &w.zones[1];
    let (dx,dz) = (zone.x-x,zone.z-z);
    let d = dx.hypot(dz).max(1.);
    let [direct, nearby, ahead] = w.sight_inputs(u);
    let inputs = [
        sign*dx/d, dz/d, (d/100.).min(1.), sign*w.units.vx[u]/s.speed, w.units.vz[u]/s.speed,
        sign*w.units.yaw[u].cos(), w.units.yaw[u].sin(), speed_limit(kind,x,z)/s.speed,
        w.units.hp[u]/s.max_hp, w.units.lowest_pool(u,s), sign*zone.progress,
        sign*x/MAP_HALF, z/MAP_HALF, s.radius/15., s.speed/50., 1.,
        direct, w.recent_hit(u), nearby, ahead,
    ];
    let mut hidden = [0.; NN_MAX_HIDDEN];
    let mut out = [0.; NN_OUTPUTS];
    brain.forward(&inputs, &mut hidden, &mut out);
    if record {
        let t = &mut w.nn_telemetry;
        t.enabled = 1.;
        t.hidden_size = brain.hidden as f32;
        t.weight_count = HeliBrain::weight_count(brain.hidden) as f32;
        t.inspected_unit_id = u as f32;
        t.inputs = inputs;
        t.hidden = hidden;
        t.outputs = out;
    }
    // A separately assigned transport pilot owns navigation, so the team
    // commander never issues its usual drop order. Finish the trip in-zone.
    if kind.is_transport() && w.units.cargo_count[u] > 0 && d <= zone.radius {
        w.units.order[u] = OrderKind::UnloadAt;
        w.units.order_x[u] = x;
        w.units.order_z[u] = z;
        return;
    }
    if kind == UnitKind::SupportVehicle && w.dispatch_support(u) { return; }
    let stride = (d * (0.8 + 0.4*out[2])).min(90.);
    let bias = 0.4 + 0.3*out[3];
    w.units.target_id[u] = -1;
    w.units.order[u] = if d < 4. + 3.*out[4] { OrderKind::Idle } else { OrderKind::Move };
    w.units.order_x[u] = x + stride*(dx/d + sign*(bias*out[0] - dz/d*out[5]*0.3));
    w.units.order_z[u] = z + stride*(dz/d + bias*out[1] + sign*dx/d*out[5]*0.3);
}

#[cfg(test)]
mod sensor_tests {
    use super::*;
    #[test]
    fn loaded_pilots_finish_delivery() {
        for kind in [UnitKind::Stryker, UnitKind::TransportHeli] {
            let mut w = World::new(42);
            w.units.alive.fill(false);
            w.requisition = [0.;2];
            w.terrain = crate::navigation::Terrain::new(&[]);
            let (x,z) = (w.zones[1].x,w.zones[1].z);
            let carrier = w.spawn_unit(kind,0,x,z).unwrap();
            let squad = w.spawn_unit(UnitKind::Infantry,0,x,z).unwrap();
            assert!(w.embark_unit(squad,carrier));
            let brain=w.heli_brain;
            for _ in 0..600 {
                navigate(&mut w,carrier,&brain,false);
                w.step_headless();
                if w.units.embarked_in[squad]<0 { break; }
            }
            assert_eq!(w.units.cargo_count[carrier],0);
            assert_eq!(w.units.embarked_in[squad],-1);
            assert!(w.units.alive[squad]);
        }
    }

    #[test]
    fn only_mobile_aa_counts_as_an_air_threat() {
        let mut w = World::new(42);
        w.units.alive.fill(false);
        let heli = w.spawn_unit(UnitKind::AttackHeli, 0, 0., 0.).unwrap();
        for kind in [UnitKind::Infantry, UnitKind::AttackHeli, UnitKind::TransportHeli] {
            let id = w.spawn_unit(kind, 1, 20., 0.).unwrap();
            w.spotted_by[0][id] = true;
        }
        let (inputs, ctx) = sense_attack_heli(&w, heli);
        assert_eq!(ctx.best_aa_id, -1);
        assert_eq!(inputs[14], -1.);
        let aa = w.spawn_unit(UnitKind::AntiAir, 1, 70., 0.).unwrap();
        w.spotted_by[0][aa] = true;
        let (inputs, ctx) = sense_attack_heli(&w, heli);
        assert_eq!(ctx.best_aa_id, aa as i32);
        assert_eq!(inputs[14], 0.);
    }

    #[test]
    fn direct_sight_recent_hits_and_team_share() {
        let mut w=World::new(42);
        w.units.alive.fill(false);
        let u=w.spawn_unit(UnitKind::AttackHeli,0,0.,0.).unwrap();
        w.spawn_unit(UnitKind::Infantry,0,10.,0.).unwrap();
        let other=w.spawn_unit(UnitKind::Tank,1,20.,0.).unwrap();
        let far=w.spawn_unit(UnitKind::Tank,1,460.,400.).unwrap();
        w.spotted_by[0][far]=true;
        w.units.yaw[u]=std::f32::consts::PI;
        assert_eq!(w.local_counts(u),[1,1,0]);
        w.units.yaw[u]=0.;
        assert_eq!(w.local_counts(u),[1,1,1]);
        w.units.embarked_in[other]=far as i16;
        assert_eq!(w.direct_count(u),0);
        w.units.embarked_in[other]=-1;
        w.damage_unit(u,1,UnitKind::AntiAir as u8,1.,1.,1.,0.,0.,false,true);
        assert_eq!(w.recent_hit(u),1.);
        w.tick+=150;
        let (inputs,_) = sense_attack_heli(&w,u);
        assert_eq!(&inputs[16..], &[0.2,0.5,0.2,0.2]);
        assert_eq!(crate::commander::sense_commander(&w,0).0[20],0.5);
        assert_eq!(crate::commander::sense_commander(&w,1).0[20],0.);
        w.tick+=150;
        assert_eq!(w.recent_hit(u),0.);
        assert_eq!(crate::commander::sense_commander(&w,0).0[20],0.);
    }
}
