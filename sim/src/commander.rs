use crate::math::{clamp_world, Rng};
use crate::state::*;

pub const CMD_INPUTS: usize = 21;
pub const CMD_MAX_HIDDEN: usize = 16;
pub const CMD_OUTPUTS: usize = 12;
/// Maximum size of the 21 → 16 → 12 network.
pub const CMD_MAX_WEIGHTS: usize =
    CMD_INPUTS * CMD_MAX_HIDDEN + CMD_MAX_HIDDEN + CMD_MAX_HIDDEN * CMD_OUTPUTS + CMD_OUTPUTS;

pub const CMD_MAX_POP: usize = 48;
pub const CMD_MAX_HISTORY: usize = 256;

#[derive(Clone, Copy)]
pub struct CommanderBrain {
    pub hidden: usize,
    pub weights: [f32; CMD_MAX_WEIGHTS],
}

impl CommanderBrain {
    pub fn weight_count(hidden: usize) -> usize {
        let h = hidden.clamp(4, CMD_MAX_HIDDEN);
        CMD_INPUTS * h + h + h * CMD_OUTPUTS + CMD_OUTPUTS
    }

    pub fn new_random(hidden: usize, rng: &mut Rng) -> Self {
        let h = hidden.clamp(4, CMD_MAX_HIDDEN);
        let mut weights = [0.0_f32; CMD_MAX_WEIGHTS];
        let scale1 = (2.0 / (CMD_INPUTS + h) as f32).sqrt();
        let scale2 = (2.0 / (h + CMD_OUTPUTS) as f32).sqrt();
        let w1_end = CMD_INPUTS * h;
        let b1_end = w1_end + h;
        let w2_end = b1_end + h * CMD_OUTPUTS;
        let b2_end = w2_end + CMD_OUTPUTS;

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

    /// Zero-allocation forward pass: 20 -> H (tanh) -> 12 (tanh).
    #[inline]
    pub fn forward(
        &self,
        inputs: &[f32; CMD_INPUTS],
        hidden_out: &mut [f32; CMD_MAX_HIDDEN],
        outputs: &mut [f32; CMD_OUTPUTS],
    ) {
        let h = self.hidden.clamp(4, CMD_MAX_HIDDEN);
        let b1_off = CMD_INPUTS * h;
        let w2_off = b1_off + h;
        let b2_off = w2_off + h * CMD_OUTPUTS;

        for j in 0..h {
            let mut sum = self.weights[b1_off + j];
            let row = j * CMD_INPUTS;
            for i in 0..CMD_INPUTS {
                sum += inputs[i] * self.weights[row + i];
            }
            hidden_out[j] = sum.tanh();
        }

        for k in 0..CMD_OUTPUTS {
            let mut sum = self.weights[b2_off + k];
            let row = w2_off + k * h;
            for j in 0..h {
                sum += hidden_out[j] * self.weights[row + j];
            }
            outputs[k] = sum.tanh();
        }
    }
}

/// Live Commander neural telemetry snapshot read directly by JS for real-time NN visualization & dispatch log.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct CmdTelemetry {
    pub enabled: f32,
    pub hidden_size: f32,
    pub weight_count: f32,
    pub primary_zone: f32,      // 0=Alpha, 1=Bravo, 2=Charlie
    pub secondary_zone: f32,
    pub last_buy_kind: f32,     // -1 if none this cycle, else 0..6
    pub decision_seq: f32,      // monotonically increments every command cycle
    pub spotted_enemies: f32,
    pub inputs: [f32; CMD_INPUTS],
    pub hidden: [f32; CMD_MAX_HIDDEN],
    pub outputs: [f32; CMD_OUTPUTS],
}

impl Default for CmdTelemetry {
    fn default() -> Self {
        Self {
            enabled: 0.0,
            hidden_size: 12.0,
            weight_count: CommanderBrain::weight_count(12) as f32,
            primary_zone: 1.0,
            secondary_zone: 0.0,
            last_buy_kind: -1.0,
            decision_seq: 0.0,
            spotted_enemies: 0.0,
            inputs: [0.0; CMD_INPUTS],
            hidden: [0.0; CMD_MAX_HIDDEN],
            outputs: [0.0; CMD_OUTPUTS],
        }
    }
}

// Preserve the three objective channels of saved networks. Prefer each
// seat's own objectives, cycling secured ones out for unresolved objectives.
fn objectives(world:&World,faction:u8)->[usize;3] {
    if NUM_ZONES==3 && world.commanders==1 {return [0,1,2];}
    let mut ids:[usize;NUM_ZONES]=std::array::from_fn(|i|i);
    ids.sort_unstable_by_key(|&i|{
        let z=&world.zones[i];
        (z.owner==faction as i8 && !z.contesting, i%world.commanders!=world.seat,
         !z.contesting, i)
    });
    [ids[0],ids[1],ids[2]]
}

/// Extract 20 Fog-of-War-gated theater intelligence sensors for `faction`.
/// Strictly honors Fog of War: only enemies actively spotted by `faction` are visible to the Commander!
pub fn sense_commander(world: &World, faction: u8) -> ([f32; CMD_INPUTS], f32) {
    let f = faction as usize;
    let ef = 1 - f;
    let dir_flip = if faction == FACTION_BLUE { 1.0_f32 } else { -1.0_f32 };

    let score_diff = ((world.score[f] - world.score[ef]) / 250.0).clamp(-1.0, 1.0);
    let req_norm = (world.requisition[f] / 300.0).min(1.0) * 2.0 - 1.0;

    let mut recently_hit = 0.0_f32;
    let mut my_total = 0.0_f32;
    let mut my_armor = 0.0_f32;
    let mut my_air = 0.0_f32;
    let mut my_inf = 0.0_f32;
    let mut my_sup_active = 0.0_f32;
    let mut my_aa_arty = 0.0_f32;
    let mut hp_sum = 0.0_f32;
    let mut ammo_sum = 0.0_f32;
    let mut combat_cnt = 0.0_f32;

    let mut enemy_spotted = 0.0_f32;
    let mut enemy_armor = 0.0_f32;
    let mut enemy_air = 0.0_f32;
    let mut enemy_aa_arty = 0.0_f32;

    let mut zone_friend = [0.0_f32; NUM_ZONES];
    let mut zone_enemy = [0.0_f32; NUM_ZONES];

    for u in 0..MAX_UNITS {
        if !world.units.alive[u] {
            continue;
        }
        let kind = world.units.kind[u];
        let st = kind.stats();
        let ux = world.units.x[u];
        let uz = world.units.z[u];

        if world.units.faction[u] == faction {
            my_total += 1.0;
            if world.recent_hit(u) > 0. { recently_hit += 1.; }
            hp_sum += (world.units.hp[u] / st.max_hp).clamp(0.0, 1.0);
            if kind != UnitKind::SupportVehicle {
                ammo_sum += (world.units.lowest_pool(u, st)).clamp(0.0, 1.0);
                combat_cnt += 1.0;
            }
            match kind {
                UnitKind::Tank | UnitKind::Stryker => my_armor += 1.0,
                UnitKind::AttackHeli | UnitKind::TransportHeli => my_air += 1.0,
                UnitKind::Infantry => my_inf += 1.0,
                UnitKind::SupportVehicle => {
                    if world.units.order[u] != OrderKind::LeaveBattle && world.units.ammo[u] > 2.0 {
                        my_sup_active += 1.0;
                    }
                }
                UnitKind::AntiAir | UnitKind::Artillery => my_aa_arty += 1.0,
            }
            if world.units.embarked_in[u] < 0 && world.units.order[u] != OrderKind::LeaveBattle {
                for zi in 0..NUM_ZONES {
                    let dx = ux - world.zones[zi].x;
                    let dz = uz - world.zones[zi].z;
                    if dx * dx + dz * dz < 165.0 * 165.0 {
                        zone_friend[zi] += 1.0;
                    }
                }
            }
        } else {
            // Strict Fog of War: Commander only sees spotted contacts!
            if !world.spotted_by[f][u] || world.units.embarked_in[u] >= 0 {
                continue;
            }
            enemy_spotted += 1.0;
            match kind {
                UnitKind::Tank => enemy_armor += 1.0,
                UnitKind::AttackHeli | UnitKind::TransportHeli => enemy_air += 1.0,
                UnitKind::AntiAir | UnitKind::Artillery => enemy_aa_arty += 1.0,
                _ => {}
            }
            for zi in 0..NUM_ZONES {
                let dx = ux - world.zones[zi].x;
                let dz = uz - world.zones[zi].z;
                if dx * dx + dz * dz < 165.0 * 165.0 {
                    zone_enemy[zi] += 1.0;
                }
            }
        }
    }

    let inv_my = 1.0 / my_total.max(1.0);
    let avg_hp = (hp_sum * inv_my) * 2.0 - 1.0;
    let avg_ammo = if combat_cnt > 0.0 {
        (ammo_sum / combat_cnt) * 2.0 - 1.0
    } else {
        0.0
    };

    let slots=objectives(world,faction);
    let inputs = [
        score_diff,
        req_norm,
        (my_total / 20.0).min(1.0) * 2.0 - 1.0,
        (enemy_spotted / 14.0).min(1.0) * 2.0 - 1.0,
        (world.zones[slots[0]].progress * dir_flip).clamp(-1.0, 1.0),
        (world.zones[slots[1]].progress * dir_flip).clamp(-1.0, 1.0),
        (world.zones[slots[2]].progress * dir_flip).clamp(-1.0, 1.0),
        ((zone_enemy[slots[0]] - zone_friend[slots[0]]) / 5.0).clamp(-1.0, 1.0),
        ((zone_enemy[slots[1]] - zone_friend[slots[1]]) / 5.0).clamp(-1.0, 1.0),
        ((zone_enemy[slots[2]] - zone_friend[slots[2]]) / 5.0).clamp(-1.0, 1.0),
        (my_armor * inv_my * 3.0).min(1.0) * 2.0 - 1.0,
        (my_air * inv_my * 3.0).min(1.0) * 2.0 - 1.0,
        (my_inf * inv_my * 2.5).min(1.0) * 2.0 - 1.0,
        (my_sup_active / 3.0).min(1.0) * 2.0 - 1.0,
        (my_aa_arty / 4.0).min(1.0) * 2.0 - 1.0,
        (enemy_armor / 5.0).min(1.0) * 2.0 - 1.0,
        (enemy_air / 4.0).min(1.0) * 2.0 - 1.0,
        (enemy_aa_arty / 4.0).min(1.0) * 2.0 - 1.0,
        avg_ammo,
        avg_hp,
        recently_hit * inv_my,
    ];

    (inputs, enemy_spotted)
}

/// Execute one strategic command cycle of the Tiny Commander Network for `faction`.
/// Outputs control:
/// - Zone focus allocation across Alpha / Bravo / Charlie
/// - Operational posture (Aggression & Logistics/Resupply breakoff discipline)
/// - Reinforcement procurement across all 7 unit categories
pub fn apply_commander_nn(
    world: &mut World,
    faction: u8,
    brain: &CommanderBrain,
    record_telemetry: bool,
) {
    let (inputs, spotted_enemies) = sense_commander(world, faction);
    let mut hidden = [0.0_f32; CMD_MAX_HIDDEN];
    let mut out = [0.0_f32; CMD_OUTPUTS];
    brain.forward(&inputs, &mut hidden, &mut out);

    let slots=objectives(world,faction);
    let mut channels=[0,1,2];
    channels.sort_by(|&a,&b|out[b].total_cmp(&out[a]));
    let zone_order=channels.map(|i|slots[i]);
    let primary_z = zone_order[0];
    let secondary_z = zone_order[1];

    let aggression = out[3]; // -1 defensive standoff .. +1 aggressive push
    let logistics_urge = out[4] * 0.5 + 0.5; // 0..1

    // 2. Strategic Procurement: choose best unit category from neural outputs [5..12]
    let mut purchased_kind: i32 = -1;
    let counts = world.production_counts(faction);
    if !world.purchase_turn(faction) {
        // Another commander currently has the spending turn.
    } else if let Some(purchase)=world.priority_purchase(faction,&counts) {
        purchased_kind=purchase;
    } else if world.count_faction_units(faction) < faction_limit() - 2 {
        let policy = crate::ai::PurchasePolicy::new(&counts);
        let opening = policy.opening(world.requisition[faction as usize], Some(&out[5..]));
        // Do not accumulate empty transports when an automatic pickup is already available.
        let spare_transport = (0..MAX_UNITS).any(|i| world.units.alive[i]
            && world.units.faction[i]==faction && world.units.kind[i].is_transport()
            && world.units.cargo_count[i]==0 && !world.manual_path[i]
            && matches!(world.units.order[i],OrderKind::Move|OrderKind::Idle|OrderKind::AttackMove));
        let mut best_k: i32 = -1;
        let mut best_score = -0.18_f32; // Below -0.18 => save CP for a bigger purchase
        // Existing commander networks have seven production outputs.
        for k in 0..7 {
            let Some(uk) = UnitKind::from_u8(k as u8) else {
                continue;
            };
            if !policy.allows(uk) || (uk==UnitKind::TransportHeli && spare_transport) {continue;}
            let score = out[5 + k];
            if score > best_score {
                best_score = score;
                best_k = k as i32;
            }
        }
        if let Some(kind) = opening { best_k = kind as i32; }
        if best_k >= 0 {
            if let Some(uk) = UnitKind::from_u8(best_k as u8) {
                // The existing transport output covers both carriers without changing saved weights.
                let uk = if uk == UnitKind::TransportHeli && world.requisition[faction as usize] < uk.stats().cost {
                    UnitKind::Stryker
                } else { uk };
                if world.requisition[faction as usize] >= uk.stats().cost
                    && world.try_produce_unit(faction, uk) >= 0
                {
                    purchased_kind = uk as i32;
                }
            }
        }
    }

    // 3. Collect active (non-leaving) friendly Support Vehicles for logistics routing
    let mut support_ids = [0usize; 8];
    let mut support_len = 0usize;
    for i in 0..MAX_UNITS {
        if world.units.alive[i]
            && world.units.faction[i] == faction
            && world.units.kind[i] == UnitKind::SupportVehicle
            && world.units.order[i] != OrderKind::LeaveBattle
            && world.units.ammo[i] > 1.0
            && support_len < 8
        {
            support_ids[support_len] = i;
            support_len += 1;
        }
    }

    // Dynamic resupply breakoff threshold shaped by Commander's logistics_urge
    let ammo_thresh = 0.12 + logistics_urge * 0.28; // 12% .. 40%
    let hp_thresh = 0.22 + logistics_urge * 0.32;   // 22% .. 54%
    let own_side = if faction == FACTION_BLUE { -1.0_f32 } else { 1.0_f32 };
    // Defensive posture stages units slightly on friendly ridge side; aggressive posture storms the zone center
    let standoff_shift = (1.0 - (aggression * 0.5 + 0.5)) * 42.0;

    // 4. Issue operational orders down the chain of command
    let mut squad_idx = 0usize;
    for i in 0..MAX_UNITS {
        if !world.units.alive[i]
            || world.units.faction[i] != faction
            || world.unit_seat[i]!=world.seat
            || world.units.embarked_in[i] >= 0
            || world.manual_path[i]
            || world.units.order[i] == OrderKind::LeaveBattle
        {
            continue;
        }
        let kind = world.units.kind[i];
        if world.controller_override(i).is_some() { continue; }
        if faction == FACTION_BLUE && world.heli_nn_enabled && kind == world.pilot_kind {
            continue;
        }
        if let Some(teams) = &world.matchup {
            let team = &teams[faction as usize];
            if team.scripted[kind as usize] || team.pilots[kind as usize].is_some() { continue; }
        }
        let stats = kind.stats();

        // Resupply & repair pull-back discipline
        if matches!(
            kind,
            UnitKind::Tank | UnitKind::AttackHeli | UnitKind::Infantry | UnitKind::AntiAir | UnitKind::Artillery
        ) {
            let needs_ammo = world.units.lowest_pool(i, stats) <= ammo_thresh;
            let needs_hp = world.units.hp[i] <= stats.max_hp * hp_thresh;
            if (needs_ammo || needs_hp) && world.units.order[i] != OrderKind::ResupplyAt {
                let mut best_sup: i16 = -1;
                let mut best_d2 = f32::MAX;
                for s_idx in 0..support_len {
                    let s = support_ids[s_idx];
                    let dx = world.units.x[s] - world.units.x[i];
                    let dz = world.units.z[s] - world.units.z[i];
                    let d2 = dx * dx + dz * dz;
                    if d2 < best_d2 {
                        best_d2 = d2;
                        best_sup = s as i16;
                    }
                }
                world.units.order[i] = OrderKind::ResupplyAt;
                world.units.target_id[i] = best_sup;
                if best_sup < 0 {
                    let (hx, hz) = World::hq_pos(faction);
                    world.units.order_x[i] = hx;
                    world.units.order_z[i] = hz;
                }
                continue;
            }
            if world.units.order[i] == OrderKind::ResupplyAt {
                continue;
            }
        }

        match kind {
            UnitKind::SupportVehicle => {
                if world.units.order[i] != OrderKind::LeaveBattle && !world.dispatch_support(i) && world.units.order[i]!=OrderKind::AttackMove {
                    world.units.order[i] = OrderKind::Idle;
                    world.units.target_id[i] = -1;
                }
            }
            UnitKind::TransportHeli | UnitKind::Stryker => {
                if world.units.cargo_count[i] > 0 {
                    if world.units.order[i] != OrderKind::UnloadAt {
                        // Drop airlifted infantry on the highest-priority zone we don't yet own
                        let drop_z = if world.zones[primary_z].owner != faction as i8 {
                            primary_z
                        } else {
                            secondary_z
                        };
                        world.units.order[i] = OrderKind::UnloadAt;
                        world.units.order_x[i] =
                            clamp_world(world.zones[drop_z].x + world.rng.range(-18.0, 18.0));
                        world.units.order_z[i] =
                            clamp_world(world.zones[drop_z].z + world.rng.range(-18.0, 18.0));
                    }
                } else if matches!(world.units.order[i],OrderKind::Idle|OrderKind::Move|OrderKind::AttackMove) {
                    world.assign_pickup(i,360.);
                }
            }
            UnitKind::Tank | UnitKind::AttackHeli | UnitKind::Infantry => {
                // Allocate ~60% to primary objective, ~30% to secondary, ~10% to tertiary/flank
                let target_z = match squad_idx % 5 {
                    0 | 1 | 2 => primary_z,
                    3 => secondary_z,
                    _ => zone_order[2],
                };
                squad_idx += 1;

                // Re-direct idle units or units far from the Commander's chosen sector
                let zx = clamp_world(world.zones[target_z].x + own_side * standoff_shift);
                let zz = world.zones[target_z].z;
                let d_order = ((world.units.order_x[i] - zx).powi(2) + (world.units.order_z[i] - zz).powi(2)).sqrt();
                if world.units.order[i] == OrderKind::Idle || d_order > 145.0 {
                    let spread = if kind == UnitKind::AttackHeli { 36.0 } else { 24.0 };
                    world.units.order[i] = OrderKind::AttackMove;
                    world.units.order_x[i] = clamp_world(zx + world.rng.range(-spread, spread));
                    world.units.order_z[i] = clamp_world(zz + world.rng.range(-spread, spread));
                }
            }
            UnitKind::AntiAir => {
                let aa_x = clamp_world(world.zones[primary_z].x + own_side * (72.0 + standoff_shift * 0.7));
                let aa_z = world.zones[primary_z].z;
                let d_order = ((world.units.order_x[i] - aa_x).powi(2) + (world.units.order_z[i] - aa_z).powi(2)).sqrt();
                if world.units.order[i] == OrderKind::Idle || d_order > 130.0 {
                    world.units.order[i] = OrderKind::AttackMove;
                    world.units.order_x[i] = clamp_world(aa_x + world.rng.range(-18.0, 18.0));
                    world.units.order_z[i] = clamp_world(aa_z + world.rng.range(-30.0, 30.0));
                }
            }
            UnitKind::Artillery => {
                let art_x = clamp_world(world.zones[primary_z].x + own_side * (245.0 + standoff_shift * 0.5));
                let art_z = world.zones[primary_z].z;
                let d_order = ((world.units.order_x[i] - art_x).powi(2) + (world.units.order_z[i] - art_z).powi(2)).sqrt();
                if world.units.order[i] == OrderKind::Idle || d_order > 160.0 {
                    world.units.order[i] = OrderKind::AttackMove;
                    world.units.order_x[i] = clamp_world(art_x + world.rng.range(-20.0, 20.0));
                    world.units.order_z[i] = clamp_world(art_z + world.rng.range(-42.0, 42.0));
                }
            }
        }
    }

    world.log_orders(faction, [primary_z, secondary_z], Some(aggression), purchased_kind);
    if record_telemetry {
        world.cmd_telemetry.enabled = 1.0;
        world.cmd_telemetry.hidden_size = brain.hidden as f32;
        world.cmd_telemetry.weight_count = CommanderBrain::weight_count(brain.hidden) as f32;
        world.cmd_telemetry.primary_zone = primary_z as f32;
        world.cmd_telemetry.secondary_zone = secondary_z as f32;
        world.cmd_telemetry.last_buy_kind = purchased_kind as f32;
        world.cmd_telemetry.decision_seq += 1.0;
        world.cmd_telemetry.spotted_enemies = spotted_enemies;
        world.cmd_telemetry.inputs = inputs;
        world.cmd_telemetry.hidden = hidden;
        world.cmd_telemetry.outputs = out;
    }
}

/// User-tunable strategic fitness weights & hyperparameters for the Commander Neural Lab.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct CmdTrainerConfig {
    pub scenario: u32,       // 0 = Fast 3-Zone Skirmish, 1 = Extended Theater Campaign
    pub pop_size: u32,       // 12..48
    pub hidden_size: u32,    // 8, 12, 16
    pub elite_count: u32,    // 2..6
    pub eval_ticks: u32,     // 900..3000
    pub mutation_rate: f32,
    pub mutation_sigma: f32,

    // Strategic reward shaping sliders
    pub w_zone_control: f32, // reward per held zone + domination
    pub w_score_lead: f32,   // reward for victory-point lead
    pub w_attrition: f32,    // reward for destroying enemy force value
    pub w_survival: f32,     // reward for preserving friendly army value
    pub w_economy: f32,      // reward for smart CP spending & supply recovery
    pub w_capture: f32,
    pub w_win_bonus: f32,    // bonus for outright victory (all 3 zones or 1000 pts)
}

impl Default for CmdTrainerConfig {
    fn default() -> Self {
        Self {
            scenario: 0,
            pop_size: 20,
            hidden_size: 12,
            elite_count: 4,
            eval_ticks: 1500, // 25s simulated full combined-arms battle
            mutation_rate: 0.16,
            mutation_sigma: 0.28,

            w_zone_control: 45.0,
            w_score_lead: 32.0,
            w_attrition: 24.0,
            w_survival: 26.0,
            w_economy: 14.0,
            w_capture: 0.,
            w_win_bonus: 80.0,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CmdTrainerStatus {
    pub generation: f32,
    pub eval_index: f32,
    pub pop_size: f32,
    pub best_fitness: f32,
    pub avg_fitness: f32,
    pub all_time_best: f32,
    pub best_zones: f32,
    pub best_score_lead: f32,
    pub best_force_ratio: f32,
    pub best_refunds: f32,
    pub weight_count: f32,
    pub history_len: f32,
    // Armata-style unseen-seed Exam results
    pub exam_win_rate: f32,
    pub exam_avg_fitness: f32,
    pub exam_avg_zones: f32,
    pub exam_avg_force_ratio: f32,
    pub exam_score_lead: f32,
    pub exam_runs: f32,
    // Expanded training diagnostics
    pub gen_min_fitness: f32,
    pub fitness_std: f32,
    pub stagnation_gens: f32,
    pub best_comp: [f32; 7], // [zone_control, score_lead, attrition, survival, economy, win_bonus, captures]
}

impl Default for CmdTrainerStatus {
    fn default() -> Self {
        Self {
            generation: 0.0,
            eval_index: 0.0,
            pop_size: 20.0,
            best_fitness: 0.0,
            avg_fitness: 0.0,
            all_time_best: -1e9,
            best_zones: 0.0,
            best_score_lead: 0.0,
            best_force_ratio: 0.5,
            best_refunds: 0.0,
            weight_count: CommanderBrain::weight_count(12) as f32,
            history_len: 0.0,
            exam_win_rate: 0.0,
            exam_avg_fitness: 0.0,
            exam_avg_zones: 0.0,
            exam_avg_force_ratio: 0.0,
            exam_score_lead: 0.0,
            exam_runs: 0.0,
            gen_min_fitness: 0.0,
            fitness_std: 0.0,
            stagnation_gens: 0.0,
            best_comp: [0.0; 7],
        }
    }
}

#[derive(Clone, Copy, Default)]
pub struct CmdEvalMetrics {
    pub fitness: f32,
    pub zones_held: f32,
    pub score_lead: f32,
    pub force_ratio: f32,
    pub refunds: f32,
    pub won: bool,
    pub comp: [f32; 7],
}

pub struct CommanderTrainer {
    pub cfg: CmdTrainerConfig,
    pub rng: Rng,
    pub pop: Box<[CommanderBrain]>,
    pub next_pop: Box<[CommanderBrain]>,
    pub fitness: [f32; CMD_MAX_POP],
    pub last_sorted_fitness: [f32; CMD_MAX_POP],
    pub metrics: [CmdEvalMetrics; CMD_MAX_POP],
    pub best_brain: CommanderBrain,
    pub status: CmdTrainerStatus,
    pub eval_idx: usize,
    pub gen_seed: u64,
    pub history: Box<[f32]>,
    pub history_len: usize,
    pub exam_details: [f32; 40],
    pub eval_world: Box<World>,
}

impl CommanderTrainer {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let cfg = CmdTrainerConfig::default();
        let h = cfg.hidden_size as usize;
        let dummy = CommanderBrain::new_random(h, &mut rng);
        let mut pop = vec![dummy; CMD_MAX_POP].into_boxed_slice();
        for i in 0..CMD_MAX_POP {
            pop[i] = CommanderBrain::new_random(h, &mut rng);
        }
        let next_pop = pop.clone();
        let best_brain = pop[0];
        let mut status = CmdTrainerStatus::default();
        status.pop_size = cfg.pop_size as f32;
        status.weight_count = CommanderBrain::weight_count(h) as f32;
        Self {
            cfg,
            rng,
            pop,
            next_pop,
            fitness: [0.0; CMD_MAX_POP],
            last_sorted_fitness: [0.0; CMD_MAX_POP],
            metrics: [CmdEvalMetrics::default(); CMD_MAX_POP],
            best_brain,
            status,
            eval_idx: 0,
            gen_seed: seed ^ 0xC0DE_5511,
            history: vec![0.0; CMD_MAX_HISTORY * 3].into_boxed_slice(),
            history_len: 0,
            exam_details: [0.0; 40],
            eval_world: Box::new(World::new(seed | 1)),
        }
    }

    pub fn reset_population(&mut self, hidden_size: u32, seed: u64) {
        self.cfg.hidden_size = hidden_size.clamp(4, 16);
        let h = self.cfg.hidden_size as usize;
        self.rng = Rng::new(seed | 1);
        for i in 0..CMD_MAX_POP {
            self.pop[i] = CommanderBrain::new_random(h, &mut self.rng);
            self.fitness[i] = 0.0;
            self.last_sorted_fitness[i] = 0.0;
            self.metrics[i] = CmdEvalMetrics::default();
        }
        self.exam_details.fill(0.0);
        self.best_brain = self.pop[0];
        self.eval_idx = 0;
        self.gen_seed = seed ^ 0x7711_C0DE;
        self.history_len = 0;
        self.status = CmdTrainerStatus::default();
        self.status.pop_size = self.cfg.pop_size as f32;
        self.status.weight_count = CommanderBrain::weight_count(h) as f32;
    }

    pub fn step_batch(&mut self, batch: u32) -> u32 {
        let pop_n = (self.cfg.pop_size as usize).clamp(6, CMD_MAX_POP);
        self.status.pop_size = pop_n as f32;
        self.status.weight_count = CommanderBrain::weight_count(self.cfg.hidden_size as usize) as f32;

        let mut finished_gen = 0u32;
        for _ in 0..batch.max(1) {
            let idx = self.eval_idx;
            let brain = self.pop[idx];
            let m = evaluate_commander_brain(&mut self.eval_world, &brain, &self.cfg, self.gen_seed);
            self.fitness[idx] = m.fitness;
            self.metrics[idx] = m;

            self.eval_idx += 1;
            self.status.eval_index = self.eval_idx as f32;

            if self.eval_idx >= pop_n {
                self.finish_generation(pop_n);
                finished_gen = 1;
                break;
            }
        }
        finished_gen
    }

    /// Accept one asynchronously evaluated candidate from a Web Worker core.
    /// Returns 1 when the full generation has completed and bred, 0 otherwise.
    pub fn submit_eval(&mut self, idx: usize, m: CmdEvalMetrics) -> u32 {
        let pop_n = (self.cfg.pop_size as usize).clamp(6, CMD_MAX_POP);
        if idx >= pop_n {
            return 0;
        }
        self.status.pop_size = pop_n as f32;
        self.status.weight_count = CommanderBrain::weight_count(self.cfg.hidden_size as usize) as f32;
        self.fitness[idx] = m.fitness;
        self.metrics[idx] = m;
        self.eval_idx += 1;
        self.status.eval_index = self.eval_idx as f32;
        if self.eval_idx >= pop_n {
            self.finish_generation(pop_n);
            return 1;
        }
        0
    }

    /// Record completed parallel Exam results computed across multi-core Web Workers.
    pub fn apply_parallel_exam(&mut self, runs: usize, results: &[CmdEvalMetrics]) {
        let n = runs.clamp(1, 10).min(results.len());
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut zone_sum = 0.0_f32;
        let mut ratio_sum = 0.0_f32;
        let mut lead_sum = 0.0_f32;
        for r in 0..n {
            let m = results[r];
            if m.won {
                wins += 1.0;
            }
            fit_sum += m.fitness;
            zone_sum += m.zones_held;
            ratio_sum += m.force_ratio;
            lead_sum += m.score_lead;
            let base = r * 4;
            self.exam_details[base] = if m.won { 1.0 } else { 0.0 };
            self.exam_details[base + 1] = m.fitness;
            self.exam_details[base + 2] = m.zones_held;
            self.exam_details[base + 3] = m.score_lead;
        }
        let nf = n as f32;
        self.status.exam_win_rate = wins / nf;
        self.status.exam_avg_fitness = fit_sum / nf;
        self.status.exam_avg_zones = zone_sum / nf;
        self.status.exam_avg_force_ratio = ratio_sum / nf;
        self.status.exam_score_lead = lead_sum / nf;
        self.status.exam_runs = nf;
    }

    fn finish_generation(&mut self, pop_n: usize) {
        let mut order = [0usize; CMD_MAX_POP];
        for i in 0..pop_n {
            order[i] = i;
        }
        for i in 0..pop_n {
            for j in (i + 1)..pop_n {
                if self.fitness[order[j]] > self.fitness[order[i]] {
                    order.swap(i, j);
                }
            }
        }

        let best_i = order[0];
        let best_fit = self.fitness[best_i];
        let min_fit = self.fitness[order[pop_n - 1]];
        let best_m = self.metrics[best_i];
        let mut sum = 0.0_f32;
        for i in 0..pop_n {
            let v = self.fitness[order[i]];
            self.last_sorted_fitness[i] = v;
            sum += v;
        }
        let avg_fit = sum / pop_n as f32;
        let mut var_sum = 0.0_f32;
        for i in 0..pop_n {
            let d = self.last_sorted_fitness[i] - avg_fit;
            var_sum += d * d;
        }
        let std_fit = (var_sum / pop_n as f32).sqrt();

        if best_fit > self.status.all_time_best || self.status.generation == 0.0 {
            self.status.all_time_best = best_fit;
            self.best_brain = self.pop[best_i];
            self.status.best_zones = best_m.zones_held;
            self.status.best_score_lead = best_m.score_lead;
            self.status.best_force_ratio = best_m.force_ratio;
            self.status.best_refunds = best_m.refunds;
            self.status.best_comp = best_m.comp;
            self.status.stagnation_gens = 0.0;
        } else {
            self.status.stagnation_gens += 1.0;
        }

        self.status.generation += 1.0;
        self.status.best_fitness = best_fit;
        self.status.avg_fitness = avg_fit;
        self.status.gen_min_fitness = min_fit;
        self.status.fitness_std = std_fit;

        if self.history_len < CMD_MAX_HISTORY {
            self.history[self.history_len * 3] = best_fit;
            self.history[self.history_len * 3 + 1] = avg_fit;
            self.history[self.history_len * 3 + 2] = min_fit;
            self.history_len += 1;
        } else {
            for i in 0..(CMD_MAX_HISTORY - 1) {
                self.history[i * 3] = self.history[(i + 1) * 3];
                self.history[i * 3 + 1] = self.history[(i + 1) * 3 + 1];
                self.history[i * 3 + 2] = self.history[(i + 1) * 3 + 2];
            }
            self.history[(CMD_MAX_HISTORY - 1) * 3] = best_fit;
            self.history[(CMD_MAX_HISTORY - 1) * 3 + 1] = avg_fit;
            self.history[(CMD_MAX_HISTORY - 1) * 3 + 2] = min_fit;
        }
        self.status.history_len = self.history_len as f32;

        let elites = (self.cfg.elite_count as usize).clamp(1, pop_n / 2);
        self.next_pop[0] = self.best_brain;
        for e in 1..elites {
            self.next_pop[e] = self.pop[order[e - 1]];
        }
        let pool = (pop_n / 2).max(2);
        for slot in elites..pop_n {
            let p1 = order[(self.rng.next_u64() as usize) % pool];
            let p2 = order[(self.rng.next_u64() as usize) % pool];
            let mut child = CommanderBrain::crossover(&self.pop[p1], &self.pop[p2], &mut self.rng);
            child.mutate(&mut self.rng, self.cfg.mutation_rate, self.cfg.mutation_sigma);
            self.next_pop[slot] = child;
        }
        core::mem::swap(&mut self.pop, &mut self.next_pop);
        self.eval_idx = 0;
        self.status.eval_index = 0.0;
        self.gen_seed = self.rng.next_u64() | 1;
    }

    /// Armata-style unseen-seed Exam: test champion Commander Brain against Crimson AI across `runs` fresh battles.
    pub fn run_exam(&mut self, runs: u32) {
        let n = runs.clamp(1, 10);
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut zone_sum = 0.0_f32;
        let mut ratio_sum = 0.0_f32;
        let mut lead_sum = 0.0_f32;

        let mut exam_cfg = self.cfg;
        exam_cfg.eval_ticks = exam_cfg.eval_ticks.max(1800);

        for r in 0..n {
            let unseen_seed = 0xC00D_0000_u64.wrapping_add((r as u64 + 1) * 0x9E37_79B9);
            let m = evaluate_commander_brain(&mut self.eval_world, &self.best_brain, &exam_cfg, unseen_seed);
            if m.won {
                wins += 1.0;
            }
            fit_sum += m.fitness;
            zone_sum += m.zones_held;
            ratio_sum += m.force_ratio;
            lead_sum += m.score_lead;
            let base = (r as usize) * 4;
            self.exam_details[base] = if m.won { 1.0 } else { 0.0 };
            self.exam_details[base + 1] = m.fitness;
            self.exam_details[base + 2] = m.zones_held;
            self.exam_details[base + 3] = m.score_lead;
        }
        let nf = n as f32;
        self.status.exam_win_rate = wins / nf;
        self.status.exam_avg_fitness = fit_sum / nf;
        self.status.exam_avg_zones = zone_sum / nf;
        self.status.exam_avg_force_ratio = ratio_sum / nf;
        self.status.exam_score_lead = lead_sum / nf;
        self.status.exam_runs = nf;
    }

    pub fn load_best_weights(&mut self, hidden: usize, src: &[f32]) {
        let h = hidden.clamp(4, 16);
        let count = CommanderBrain::weight_count(h).min(src.len()).min(CMD_MAX_WEIGHTS);
        self.cfg.hidden_size = h as u32;
        self.best_brain.hidden = h;
        for i in 0..count {
            self.best_brain.weights[i] = src[i];
        }
        self.pop[0] = self.best_brain;
        for i in 1..CMD_MAX_POP {
            let mut b = self.best_brain;
            b.mutate(&mut self.rng, 0.22, 0.22);
            self.pop[i] = b;
        }
        self.status.weight_count = CommanderBrain::weight_count(h) as f32;
    }
}

/// Fast headless evaluation of one Tiny Commander Network in a full 1x1 km 3-zone combined-arms battle vs Crimson AI.
pub fn evaluate_commander_brain(
    w: &mut World,
    brain: &CommanderBrain,
    cfg: &CmdTrainerConfig,
    seed: u64,
) -> CmdEvalMetrics {
    w.reset_evaluation(seed);
    if let Some(teams) = &mut w.matchup {
        w.ai_blue_enabled = true;
        teams[FACTION_BLUE as usize].commander = Some(*brain);
    } else {
        w.cmd_nn_enabled = true;
        w.cmd_brain = *brain;
    }

    let ticks = if cfg.scenario == 1 {
        cfg.eval_ticks.clamp(1200, 3600)
    } else {
        cfg.eval_ticks.clamp(900, 2400)
    };

    let ticks = w.evaluation_limit(ticks);
    let mut zone_ticks_blue = 0.0_f32;
    let mut zone_ticks_red = 0.0_f32;
    let mut samples = 0.0_f32;

    for t in 0..ticks {
        w.step_headless();
        if (t % 30) == 0 {
            samples += 1.0;
            for z in 0..NUM_ZONES {
                zone_ticks_blue += w.zones[z].progress.max(0.0);
                zone_ticks_red += (-w.zones[z].progress).max(0.0);
            }
        }
        if w.winner >= 0 {
            break;
        }
    }

    let mut blue_val = 0.0_f32;
    let mut red_val = 0.0_f32;
    for u in 0..MAX_UNITS {
        if !w.units.alive[u] {
            continue;
        }
        let st = w.units.kind[u].stats();
        let val = st.cost * (0.35 + 0.65 * (w.units.hp[u] / st.max_hp).clamp(0.0, 1.0));
        if w.units.faction[u] == FACTION_BLUE {
            blue_val += val;
        } else {
            red_val += val;
        }
    }

    let mut blue_zones = 0.0_f32;
    let mut red_zones = 0.0_f32;
    for z in 0..NUM_ZONES {
        if w.zones[z].owner == FACTION_BLUE as i8 {
            blue_zones += 1.0;
        } else if w.zones[z].owner == FACTION_RED as i8 {
            red_zones += 1.0;
        }
    }

    let score_lead = w.score[0] - w.score[1];
    let force_ratio = blue_val / (blue_val + red_val).max(1.0);
    let avg_zone_adv = (zone_ticks_blue - zone_ticks_red) / samples.max(1.0);
    let refunds = w.support_refund_count as f32;
    let econ_score = (1.0 - (w.requisition[0] / 600.0).clamp(0.0, 1.0)) + refunds * 0.5;

    let won = w.winner == FACTION_BLUE as i8
        || (w.winner < 0 && (score_lead > 6.0 || (blue_zones > red_zones && force_ratio > 0.52)));

    let win_term = if w.winner == FACTION_BLUE as i8 {
        cfg.w_win_bonus
    } else if w.winner == FACTION_RED as i8 {
        -cfg.w_win_bonus * 0.8
    } else {
        0.0
    };

    let c0 = avg_zone_adv * cfg.w_zone_control;
    let c1 = (score_lead / 40.0) * cfg.w_score_lead;
    let c2 = ((1800.0 - red_val) / 600.0) * cfg.w_attrition;
    let c3 = (blue_val / 1400.0) * cfg.w_survival;
    let c4 = econ_score * cfg.w_economy;
    let c5 = win_term;

    let c6 = w.captures[FACTION_BLUE as usize] as f32 * cfg.w_capture;
    let fitness = c0 + c1 + c2 + c3 + c4 + c5 + c6;

    CmdEvalMetrics {
        fitness,
        zones_held: blue_zones,
        score_lead,
        force_ratio,
        refunds,
        won,
        comp: [c0, c1, c2, c3, c4, c5, c6],
    }
}
