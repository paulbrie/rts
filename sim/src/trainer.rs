use crate::math::Rng;
use crate::nn::{HeliBrain, NN_MAX_WEIGHTS};
use crate::state::*;

pub const MAX_POP: usize = 48;
pub const MAX_HISTORY: usize = 256;

/// User-tunable fitness shaping & evolution hyperparameters for the Attack Helicopter Neural Lab.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct TrainerConfig {
    pub scenario: u32,          // 0 = Armor Hunt vs AA Screen, 1 = Full 1x1 km Battle
    pub pop_size: u32,          // 12..48
    pub hidden_size: u32,       // 8, 12, 16
    pub elite_count: u32,       // 2..6
    pub eval_ticks: u32,        // 600..1800 (10s..30s simulated combat)
    pub mutation_rate: f32,     // 0.05..0.50
    pub mutation_sigma: f32,    // 0.05..0.75

    // Reward shaping weights (user-tunable sliders!)
    pub w_armor_kill: f32,      // reward per enemy Tank/Support destroyed by Helis
    pub w_damage: f32,          // reward per 100 damage dealt by Helis
    pub w_survival: f32,        // reward for keeping Helis alive (HP fraction)
    pub w_resupply: f32,        // reward for visiting Support Vehicle to rearm/repair
    pub w_zone_score: f32,      // reward for team capture / score advantage
    pub w_capture: f32,
    pub w_standoff: f32,        // reward for optimal stand-off distance (avoiding AA suicide)
}

impl Default for TrainerConfig {
    fn default() -> Self {
        Self {
            scenario: 0,
            pop_size: 24,
            hidden_size: 12,
            elite_count: 4,
            eval_ticks: 900, // 15 seconds of intense simulated helicopter combat per candidate
            mutation_rate: 0.18,
            mutation_sigma: 0.30,

            w_armor_kill: 45.0,
            w_damage: 14.0,
            w_survival: 35.0,
            w_resupply: 22.0,
            w_zone_score: 18.0,
            w_capture: 0.,
            w_standoff: 12.0,
        }
    }
}

/// Telemetry struct read directly by JS to draw live training charts, stats, and Armata-style exam scores.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct TrainerStatus {
    pub generation: f32,
    pub eval_index: f32,
    pub pop_size: f32,
    pub best_fitness: f32,
    pub avg_fitness: f32,
    pub all_time_best: f32,
    pub best_kills: f32,
    pub best_damage: f32,
    pub best_survival: f32,
    pub best_resupplies: f32,
    pub weight_count: f32,
    pub history_len: f32,
    // Armata-style unseen-map Exam results
    pub exam_win_rate: f32,
    pub exam_avg_fitness: f32,
    pub exam_avg_kills: f32,
    pub exam_avg_survival: f32,
    pub exam_score_lead: f32,
    pub exam_runs: f32,
    // Expanded training diagnostics
    pub gen_min_fitness: f32,
    pub fitness_std: f32,
    pub stagnation_gens: f32,
    pub best_comp: [f32; 7], // [armor_kills, damage, survival, resupply, zone_score, standoff, captures]
}

impl Default for TrainerStatus {
    fn default() -> Self {
        Self {
            generation: 0.0,
            eval_index: 0.0,
            pop_size: 24.0,
            best_fitness: 0.0,
            avg_fitness: 0.0,
            all_time_best: -1e9,
            best_kills: 0.0,
            best_damage: 0.0,
            best_survival: 0.0,
            best_resupplies: 0.0,
            weight_count: HeliBrain::weight_count(12) as f32,
            history_len: 0.0,
            exam_win_rate: 0.0,
            exam_avg_fitness: 0.0,
            exam_avg_kills: 0.0,
            exam_avg_survival: 0.0,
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
pub struct EvalMetrics {
    pub fitness: f32,
    pub armor_kills: f32,
    pub heli_damage: f32,
    pub survival: f32,
    pub resupplies: f32,
    pub score_lead: f32,
    pub won: bool,
    pub comp: [f32; 7],
}

pub struct HeliTrainer {
    pub cfg: TrainerConfig,
    pub rng: Rng,
    pub pop: Box<[HeliBrain]>,
    pub next_pop: Box<[HeliBrain]>,
    pub fitness: [f32; MAX_POP],
    pub last_sorted_fitness: [f32; MAX_POP],
    pub metrics: [EvalMetrics; MAX_POP],
    pub best_brain: HeliBrain,
    pub status: TrainerStatus,
    pub eval_idx: usize,
    pub gen_seed: u64,
    // Flat history buffer for sparkline + spread bands: [best0, avg0, min0, ...]
    pub history: Box<[f32]>,
    pub history_len: usize,
    // Per-seed Exam breakdown (up to 10 runs x 4 floats: [won, fitness, kills, survival])
    pub exam_details: [f32; 40],
    // Single reusable heap-allocated evaluation world (zero WASM stack pressure, zero allocs per eval!)
    pub eval_world: Box<World>,
}

impl HeliTrainer {
    pub fn new(seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let cfg = TrainerConfig::default();
        let h = cfg.hidden_size as usize;
        let dummy = HeliBrain::new_random(h, &mut rng);
        let mut pop = vec![dummy; MAX_POP].into_boxed_slice();
        for i in 0..MAX_POP {
            pop[i] = HeliBrain::new_random(h, &mut rng);
        }
        let next_pop = pop.clone();
        let best_brain = pop[0];
        let mut status = TrainerStatus::default();
        status.pop_size = cfg.pop_size as f32;
        status.weight_count = HeliBrain::weight_count(h) as f32;
        Self {
            cfg,
            rng,
            pop,
            next_pop,
            fitness: [0.0; MAX_POP],
            last_sorted_fitness: [0.0; MAX_POP],
            metrics: [EvalMetrics::default(); MAX_POP],
            best_brain,
            status,
            eval_idx: 0,
            gen_seed: seed ^ 0xA5A5_1234,
            history: vec![0.0; MAX_HISTORY * 3].into_boxed_slice(),
            history_len: 0,
            exam_details: [0.0; 40],
            eval_world: Box::new(World::new(seed | 1)),
        }
    }

    pub fn reset_population(&mut self, hidden_size: u32, seed: u64) {
        self.cfg.hidden_size = hidden_size.clamp(4, 16);
        let h = self.cfg.hidden_size as usize;
        self.rng = Rng::new(seed | 1);
        for i in 0..MAX_POP {
            self.pop[i] = HeliBrain::new_random(h, &mut self.rng);
            self.fitness[i] = 0.0;
            self.last_sorted_fitness[i] = 0.0;
            self.metrics[i] = EvalMetrics::default();
        }
        self.exam_details.fill(0.0);
        self.best_brain = self.pop[0];
        self.eval_idx = 0;
        self.gen_seed = seed ^ 0x55AA_9911;
        self.history_len = 0;
        self.status = TrainerStatus::default();
        self.status.pop_size = self.cfg.pop_size as f32;
        self.status.weight_count = HeliBrain::weight_count(h) as f32;
    }

    /// Evaluate `batch` candidates synchronously in Rust WASM (called per animation frame so UI stays 60fps!).
    /// Returns 1 when a full generation just finished, 0 otherwise.
    pub fn step_batch(&mut self, batch: u32) -> u32 {
        let pop_n = (self.cfg.pop_size as usize).clamp(6, MAX_POP);
        self.status.pop_size = pop_n as f32;
        self.status.weight_count = HeliBrain::weight_count(self.cfg.hidden_size as usize) as f32;

        let mut finished_gen = 0u32;
        for _ in 0..batch.max(1) {
            let idx = self.eval_idx;
            let brain = self.pop[idx];
            let m = evaluate_heli_brain(&mut self.eval_world, &brain, &self.cfg, self.gen_seed);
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
    pub fn submit_eval(&mut self, idx: usize, m: EvalMetrics) -> u32 {
        let pop_n = (self.cfg.pop_size as usize).clamp(6, MAX_POP);
        if idx >= pop_n {
            return 0;
        }
        self.status.pop_size = pop_n as f32;
        self.status.weight_count = HeliBrain::weight_count(self.cfg.hidden_size as usize) as f32;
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
    pub fn apply_parallel_exam(&mut self, runs: usize, results: &[EvalMetrics]) {
        let n = runs.clamp(1, 10).min(results.len());
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut kill_sum = 0.0_f32;
        let mut surv_sum = 0.0_f32;
        let mut lead_sum = 0.0_f32;
        for r in 0..n {
            let m = results[r];
            if m.won {
                wins += 1.0;
            }
            fit_sum += m.fitness;
            kill_sum += m.armor_kills;
            surv_sum += m.survival;
            lead_sum += m.score_lead;
            let base = r * 4;
            self.exam_details[base] = if m.won { 1.0 } else { 0.0 };
            self.exam_details[base + 1] = m.fitness;
            self.exam_details[base + 2] = m.armor_kills;
            self.exam_details[base + 3] = m.survival;
        }
        let nf = n as f32;
        self.status.exam_win_rate = wins / nf;
        self.status.exam_avg_fitness = fit_sum / nf;
        self.status.exam_avg_kills = kill_sum / nf;
        self.status.exam_avg_survival = surv_sum / nf;
        self.status.exam_score_lead = lead_sum / nf;
        self.status.exam_runs = nf;
    }

    fn finish_generation(&mut self, pop_n: usize) {
        // Sort indices descending by fitness
        let mut order = [0usize; MAX_POP];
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
            self.status.best_kills = best_m.armor_kills;
            self.status.best_damage = best_m.heli_damage;
            self.status.best_survival = best_m.survival;
            self.status.best_resupplies = best_m.resupplies;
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

        if self.history_len < MAX_HISTORY {
            self.history[self.history_len * 3] = best_fit;
            self.history[self.history_len * 3 + 1] = avg_fit;
            self.history[self.history_len * 3 + 2] = min_fit;
            self.history_len += 1;
        } else {
            for i in 0..(MAX_HISTORY - 1) {
                self.history[i * 3] = self.history[(i + 1) * 3];
                self.history[i * 3 + 1] = self.history[(i + 1) * 3 + 1];
                self.history[i * 3 + 2] = self.history[(i + 1) * 3 + 2];
            }
            self.history[(MAX_HISTORY - 1) * 3] = best_fit;
            self.history[(MAX_HISTORY - 1) * 3 + 1] = avg_fit;
            self.history[(MAX_HISTORY - 1) * 3 + 2] = min_fit;
        }
        self.status.history_len = self.history_len as f32;

        // Breed next generation into reusable heap buffer (zero stack copy!)
        let elites = (self.cfg.elite_count as usize).clamp(1, pop_n / 2);
        self.next_pop[0] = self.best_brain;
        for e in 1..elites {
            self.next_pop[e] = self.pop[order[e - 1]];
        }
        let pool = (pop_n / 2).max(2);
        for slot in elites..pop_n {
            let p1 = order[(self.rng.next_u64() as usize) % pool];
            let p2 = order[(self.rng.next_u64() as usize) % pool];
            let mut child = HeliBrain::crossover(&self.pop[p1], &self.pop[p2], &mut self.rng);
            child.mutate(&mut self.rng, self.cfg.mutation_rate, self.cfg.mutation_sigma);
            self.next_pop[slot] = child;
        }
        core::mem::swap(&mut self.pop, &mut self.next_pop);
        self.eval_idx = 0;
        self.status.eval_index = 0.0;
        // Rotate evaluation seed every generation so brains generalize rather than memorize one RNG stream
        self.gen_seed = self.rng.next_u64() | 1;
    }

    /// Armata-style Exam: test best_brain across `runs` unseen map/battle seeds against the built-in AI.
    pub fn run_exam(&mut self, runs: u32) {
        let n = runs.clamp(1, 10);
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut kill_sum = 0.0_f32;
        let mut surv_sum = 0.0_f32;
        let mut lead_sum = 0.0_f32;

        let mut exam_cfg = self.cfg;
        exam_cfg.eval_ticks = 1200; // 20s full evaluation per exam game

        for r in 0..n {
            let unseen_seed = 0xE4A1_0000_u64.wrapping_add((r as u64 + 1) * 0x9E37_79B9);
            let m = evaluate_heli_brain(&mut self.eval_world, &self.best_brain, &exam_cfg, unseen_seed);
            if m.won {
                wins += 1.0;
            }
            fit_sum += m.fitness;
            kill_sum += m.armor_kills;
            surv_sum += m.survival;
            lead_sum += m.score_lead;
            let base = (r as usize) * 4;
            self.exam_details[base] = if m.won { 1.0 } else { 0.0 };
            self.exam_details[base + 1] = m.fitness;
            self.exam_details[base + 2] = m.armor_kills;
            self.exam_details[base + 3] = m.survival;
        }
        let nf = n as f32;
        self.status.exam_win_rate = wins / nf;
        self.status.exam_avg_fitness = fit_sum / nf;
        self.status.exam_avg_kills = kill_sum / nf;
        self.status.exam_avg_survival = surv_sum / nf;
        self.status.exam_score_lead = lead_sum / nf;
        self.status.exam_runs = nf;
    }

    pub fn load_best_weights(&mut self, hidden: usize, src: &[f32]) {
        let h = hidden.clamp(4, 16);
        let count = HeliBrain::weight_count(h).min(src.len()).min(NN_MAX_WEIGHTS);
        self.cfg.hidden_size = h as u32;
        self.best_brain.hidden = h;
        for i in 0..count {
            self.best_brain.weights[i] = src[i];
        }
        // Seed population around imported brain so user can continue fine-tuning it!
        self.pop[0] = self.best_brain;
        for i in 1..MAX_POP {
            let mut b = self.best_brain;
            b.mutate(&mut self.rng, 0.25, 0.25);
            self.pop[i] = b;
        }
        self.status.weight_count = HeliBrain::weight_count(h) as f32;
    }
}

/// Build the focused Attack Helicopter Training Drill scenario (Scenario 0) on the real 1x1 km hills!
pub fn setup_heli_drill_world(world: &mut World) {
    world.records.clear();
    for i in 0..MAX_UNITS {
        world.units.alive[i] = false;
    }
    world.score = [0.0, 0.0];
    world.requisition = [0.0, 0.0]; // Fixed tactical drill forces (no random reinforcements)
    world.winner = -1;
    world.win_reason = 0;

    if world.pilot_kind != UnitKind::AttackHeli {
        let zone = world.zones[1];
        let distance = (world.pilot_kind.stats().speed * 5.0).clamp(6., 70.);
        let offset = world.rng.range(-0.5, 0.5) * distance;
        for side in [-1., 1.] {
            world.spawn_unit(world.pilot_kind, FACTION_BLUE, zone.x-distance, zone.z+offset+side*5.);
        }
        return;
    }
    // Blue Attack Helicopter Wing (2 Apaches) + 1 Support Vehicle + 1 Friendly Tank pushing Bravo
    let j1 = world.rng.range(-25.0, 25.0);
    let j2 = world.rng.range(-25.0, 25.0);
    world.spawn_unit(UnitKind::AttackHeli, FACTION_BLUE, -185.0, -45.0 + j1);
    world.spawn_unit(UnitKind::AttackHeli, FACTION_BLUE, -185.0, 45.0 + j2);
    world.spawn_unit(UnitKind::SupportVehicle, FACTION_BLUE, -255.0, 0.0);
    if let Some(t) = world.spawn_unit(UnitKind::Tank, FACTION_BLUE, -195.0, 0.0) {
        world.units.order[t] = OrderKind::AttackMove;
        world.units.order_x[t] = -15.0;
        world.units.order_z[t] = 0.0;
    }

    // Red Defending Force around Bravo Hill: 2 Tanks, 1 Rear Artillery, 1 Mobile AA, 1 Infantry, 1 Red Attack Heli
    world.spawn_unit(UnitKind::Tank, FACTION_RED, 25.0, -32.0);
    world.spawn_unit(UnitKind::Tank, FACTION_RED, 35.0, 32.0);
    world.spawn_unit(UnitKind::Artillery, FACTION_RED, 165.0, 12.0);
    world.spawn_unit(UnitKind::AntiAir, FACTION_RED, 95.0, -24.0);
    world.spawn_unit(UnitKind::Infantry, FACTION_RED, 55.0, 55.0);
    let rhz = world.rng.range(-40.0, 40.0);
    world.spawn_unit(UnitKind::AttackHeli, FACTION_RED, 155.0, rhz);
}

/// Fast headless evaluation of one Attack Helicopter neural brain in Rust WASM (zero stack/heap churn!).
pub fn evaluate_heli_brain(w: &mut World, brain: &HeliBrain, cfg: &TrainerConfig, seed: u64) -> EvalMetrics {
    evaluate_observed(w, brain, cfg, seed, |_, _| {})
}

pub fn evaluate_observed(w: &mut World, brain: &HeliBrain, cfg: &TrainerConfig,
                         seed: u64, mut observe: impl FnMut(&World, u32)) -> EvalMetrics {
    w.reset_evaluation(seed);
    if cfg.scenario == 0 && !w.full_evaluation {
        setup_heli_drill_world(w);
    }
    w.ai_blue_enabled = true;
    if let Some(teams) = &mut w.matchup {
        let blue = &mut teams[FACTION_BLUE as usize];
        blue.scripted[w.pilot_kind as usize] = false;
        blue.pilots[w.pilot_kind as usize] = Some(*brain);
    } else {
        w.heli_nn_enabled = true;
        w.heli_brain = *brain;
    }

    if w.pilot_kind != UnitKind::AttackHeli {
        return evaluate_navigation(w, cfg);
    }
    let mut standoff_accum = 0.0_f32;
    let mut standoff_samples = 0.0_f32;
    let ticks = w.evaluation_limit(cfg.eval_ticks.clamp(300, 2400));

    let mut starting = [(0usize, 0u32); MAX_UNITS];
    let mut count = 0;
    if w.heli_stop != 0 {
        for i in 0..MAX_UNITS {
            if w.units.alive[i] && w.units.faction[i] == FACTION_BLUE && w.units.kind[i] == UnitKind::AttackHeli {
                starting[count] = (i, w.spawn_tick[i]);
                count += 1;
            }
        }
    }
    observe(w, 0);
    for t in 0..ticks {
        w.step_headless();
        let done = w.winner >= 0 || helicopter_stop(w, &starting[..count]);
        if (t+1) % 60 == 0 || t+1 == ticks || done {
            observe(w, t+1);
        }
        // Sample stand-off discipline every 15 ticks
        if (t % 15) == 0 {
            for u in 0..MAX_UNITS {
                if w.units.alive[u]
                    && w.units.faction[u] == FACTION_BLUE
                    && w.units.kind[u] == UnitKind::AttackHeli
                {
                    standoff_samples += 1.0;
                    // Reward staying at smart rocket stand-off (110m..205m from nearest enemy)
                    let mut min_d = 999.0_f32;
                    for j in 0..MAX_UNITS {
                        if w.units.alive[j] && w.units.faction[j] == FACTION_RED {
                            let d = ((w.units.x[j] - w.units.x[u]).powi(2)
                                + (w.units.z[j] - w.units.z[u]).powi(2))
                            .sqrt();
                            if d < min_d {
                                min_d = d;
                            }
                        }
                    }
                    if (105.0..=210.0).contains(&min_d) {
                        standoff_accum += 1.0;
                    } else if min_d < 70.0 {
                        standoff_accum -= 0.4;
                    }
                }
            }
        }
        if done {
            break;
        }
    }

    // Measure Blue Attack Helicopter survival fraction
    let mut heli_hp_sum = 0.0_f32;
    let max_heli_hp = UnitKind::AttackHeli.stats().max_hp;
    for u in 0..MAX_UNITS {
        if w.units.alive[u]
            && w.units.faction[u] == FACTION_BLUE
            && w.units.kind[u] == UnitKind::AttackHeli
        {
            heli_hp_sum += (w.units.hp[u] / max_heli_hp).clamp(0.0, 1.0);
        }
    }
    let survival = (heli_hp_sum / 2.0).clamp(0.0, 1.0);
    let standoff_ratio = if standoff_samples > 0.0 {
        (standoff_accum / standoff_samples).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    let armor_kills = w.blue_heli_armor_kills as f32;
    let heli_damage = w.blue_heli_damage;
    let resupplies = w.blue_heli_resupply_ticks as f32 / 60.0; // seconds spent actively rearming/repairing
    let zone_adv = w.zones.iter().map(|z| z.progress).sum::<f32>(); // -3..+3
    let score_lead = w.score[0] - w.score[1];

    let c0 = armor_kills * cfg.w_armor_kill;
    let c1 = (heli_damage / 100.0) * cfg.w_damage;
    let c2 = survival * cfg.w_survival;
    let c3 = resupplies.min(4.0) * cfg.w_resupply;
    let c4 = (zone_adv * 0.5 + score_lead * 0.05) * cfg.w_zone_score;
    let c5 = standoff_ratio * cfg.w_standoff;

    let c6 = w.captures[FACTION_BLUE as usize] as f32 * cfg.w_capture;
    let fitness = c0 + c1 + c2 + c3 + c4 + c5 + c6
        + if w.winner == FACTION_BLUE as i8 { 40.0 } else { 0.0 };

    let won = w.winner == FACTION_BLUE as i8
        || (w.winner < 0 && (armor_kills >= 2.0 || score_lead > 1.0 || zone_adv > 0.4));

    EvalMetrics {
        fitness,
        armor_kills,
        heli_damage,
        survival,
        resupplies,
        score_lead,
        won,
        comp: [c0, c1, c2, c3, c4, c5, c6],
    }
}

fn evaluate_navigation(w: &mut World, cfg: &TrainerConfig) -> EvalMetrics {
    let kind = w.pilot_kind;
    let zone = &w.zones[1];
    let (x,z) = (zone.x,zone.z);
    let mut start = [0.; MAX_UNITS];
    let mut count: f32 = 0.;
    for (i,d) in start.iter_mut().enumerate() {
        if w.units.alive[i] && w.units.kind[i]==kind && w.units.faction[i]==FACTION_BLUE {
            *d = (w.units.x[i]-x).hypot(w.units.z[i]-z).max(1.);
            count += 1.;
        }
    }
    let mut progress = 0.;
    let mut samples = 0.;
    let mut reached = 0.;
    let mut health = 0.;
    let mut held = 0.;
    let mut close = 0.;
    for tick in 0..w.evaluation_limit(cfg.eval_ticks.clamp(300,2400)) {
        w.step_headless();
        if tick % 15 == 0 || w.winner >= 0 {
            samples += count;
            reached = 0.;
            health = 0.;
            for (i,&initial) in start.iter().enumerate() {
                if initial == 0. || !w.units.alive[i] || w.units.kind[i]!=kind || w.units.faction[i]!=FACTION_BLUE {continue;}
                let d = (w.units.x[i]-x).hypot(w.units.z[i]-z);
                progress += (1.-d/initial).max(-1.);
                health += w.units.hp[i]/kind.stats().max_hp;
                close += 1./(1.+d/10.);
                if d <= 10. {
                    reached += 1.;
                    if w.units.speed_kmh[i]<1. { held += 1.; }
                }
            }
        }
        if w.winner >= 0 {break;}
    }
    let samples = samples.max(1.);
    let survival = health/count.max(1.);
    let lead = w.score[0]-w.score[1];
    let comp = [reached*cfg.w_armor_kill, progress/samples*cfg.w_damage,
        survival*cfg.w_survival, held/samples*cfg.w_resupply,
        w.zones[1].progress*cfg.w_zone_score, close/samples*cfg.w_standoff,
        w.captures[FACTION_BLUE as usize] as f32 * cfg.w_capture];
    EvalMetrics {fitness:comp.iter().sum(), armor_kills:reached, heli_damage:100.*progress/samples,
        survival, resupplies:held/samples, score_lead:lead, won:reached>=count*0.5, comp}
}

pub(crate) fn helicopter_stop(w: &World, starting: &[(usize, u32)]) -> bool {
    if starting.is_empty() { return false; }
    let lost = |&(i, birth): &(usize, u32)| !w.units.alive[i] || w.spawn_tick[i] != birth;
    match w.heli_stop {
        1 => starting.iter().any(lost),
        2 => starting.iter().all(lost),
        _ => false,
    }
}

#[cfg(test)]
mod end_policy_tests {
    use super::*;
    #[test]
    fn evaluation_end_rules() {
        let mut w = World::new(45);
        setup_heli_drill_world(&mut w);
        let ids: Vec<_> = (0..MAX_UNITS).filter(|&i| w.units.alive[i] && w.units.faction[i]==FACTION_BLUE
            && w.units.kind[i]==UnitKind::AttackHeli).map(|i|(i,w.spawn_tick[i])).collect();
        assert_eq!(ids.len(),2);
        w.units.alive[ids[0].0]=false;
        assert!(!helicopter_stop(&w,&ids));
        w.heli_stop=1;
        assert!(helicopter_stop(&w,&ids));
        w.heli_stop=2;
        assert!(!helicopter_stop(&w,&ids));
        w.spawn_tick[ids[1].0]+=1;
        assert!(helicopter_stop(&w,&ids));
        assert!(!helicopter_stop(&w,&[]));
        w.ignore_match_end=true;
        w.reset_in_place(45);
        w.score[0]=victory_points()+1.;
        w.step_headless();
        assert_eq!(w.winner,-1);
        w.ignore_match_end=false;
        w.step_headless();
        assert_eq!(w.winner,0);
    }
}
