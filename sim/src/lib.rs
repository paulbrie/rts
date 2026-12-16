mod allocation;
pub mod ai;
pub mod commander;
pub mod fog;
pub mod math;
pub mod nn;
pub mod obstacles;
mod navigation;
mod oracle;
pub mod state;
pub mod tick;
pub mod trainer;

use crate::commander::{
    evaluate_commander_brain, CmdEvalMetrics, CmdTelemetry, CmdTrainerConfig, CmdTrainerStatus,
    CommanderBrain, CommanderTrainer, CMD_MAX_WEIGHTS,
};
use crate::fog::FOG_GRID;
#[cfg(test)]
use crate::math::terrain_height;
use crate::nn::{HeliBrain, NnTelemetry, NN_MAX_WEIGHTS};
use crate::state::*;
use crate::trainer::{
    evaluate_heli_brain, setup_heli_drill_world, EvalMetrics, HeliTrainer, TrainerConfig,
    TrainerStatus,
};
use core::cell::UnsafeCell;

/// Single global simulation instance inside WASM linear memory (boxed to keep WASM stack tiny).
struct GlobalWorld(UnsafeCell<Option<Box<World>>>);
unsafe impl Sync for GlobalWorld {}

struct GlobalTrainer(UnsafeCell<[Option<Box<HeliTrainer>>; NUM_UNIT_KINDS]>);
unsafe impl Sync for GlobalTrainer {}

struct GlobalCmdTrainer(UnsafeCell<Option<Box<CommanderTrainer>>>);
unsafe impl Sync for GlobalCmdTrainer {}

/// Lightweight per-Web-Worker evaluation scratchpad (~350 KB total, zero extra trainers/buffers!).
struct WorkerScratch {
    world: Box<World>,
    heli_cfg: TrainerConfig,
    cmd_cfg: CmdTrainerConfig,
    weights: [f32; CMD_MAX_WEIGHTS],
    result: [f32; 16],
    trace: Vec<f32>,
}

struct GlobalWorkerScratch(UnsafeCell<Option<Box<WorkerScratch>>>);
unsafe impl Sync for GlobalWorkerScratch {}

static WORLD: GlobalWorld = GlobalWorld(UnsafeCell::new(None));
static TRAINER: GlobalTrainer = GlobalTrainer(UnsafeCell::new([const { None }; NUM_UNIT_KINDS]));
thread_local! { static PILOT: std::cell::Cell<UnitKind> = const { std::cell::Cell::new(UnitKind::AttackHeli) }; }

#[no_mangle]
pub extern "C" fn select_pilot(kind: u32) {
    if let Some(k) = UnitKind::from_u8(kind as u8) {
        PILOT.set(k);
        world_mut().pilot_kind = k;
    }
}

#[no_mangle]
pub extern "C" fn worker_select_pilot(kind: u32) {
    if let Some(k) = UnitKind::from_u8(kind as u8) {
        worker_mut().world.pilot_kind = k;
    }
}
static CMD_TRAINER: GlobalCmdTrainer = GlobalCmdTrainer(UnsafeCell::new(None));
static WORKER: GlobalWorkerScratch = GlobalWorkerScratch(UnsafeCell::new(None));

#[inline]
fn world_mut() -> &'static mut World {
    unsafe {
        let opt = &mut *WORLD.0.get();
        if opt.is_none() {
            *opt = Some(Box::new(World::new(0x517C_C1B7_2722_0A95)));
        }
        opt.as_mut().unwrap_unchecked()
    }
}

#[inline]
fn trainer_mut() -> &'static mut HeliTrainer {
    unsafe {
        let opt = &mut (*TRAINER.0.get())[PILOT.get() as usize];
        if opt.is_none() {
            *opt = Some(Box::new(HeliTrainer::new(0xA11A_7AC4_9913_0001 + 2 * PILOT.get() as u64)));
            opt.as_mut().unwrap().eval_world.pilot_kind = PILOT.get();
        }
        opt.as_mut().unwrap_unchecked()
    }
}

#[inline]
fn cmd_trainer_mut() -> &'static mut CommanderTrainer {
    unsafe {
        let opt = &mut *CMD_TRAINER.0.get();
        if opt.is_none() {
            *opt = Some(Box::new(CommanderTrainer::new(0xC00D_7AC4_9913_0002)));
        }
        opt.as_mut().unwrap_unchecked()
    }
}

#[inline]
fn worker_mut() -> &'static mut WorkerScratch {
    unsafe {
        let opt = &mut *WORKER.0.get();
        if opt.is_none() {
            *opt = Some(Box::new(WorkerScratch {
                world: Box::new(World::new(0x7080_90A1)),
                heli_cfg: TrainerConfig::default(),
                cmd_cfg: CmdTrainerConfig::default(),
                weights: [0.0; CMD_MAX_WEIGHTS],
                result: [0.0; 16],
                trace: Vec::with_capacity(256 * 13),
            }));
        }
        opt.as_mut().unwrap_unchecked()
    }
}

#[no_mangle]
pub extern "C" fn sim_init(seed: u32) {
    let w = world_mut();
    w.reset_in_place(seed as u64);
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_step(steps: u32) {
    let w = world_mut();
    let n = steps.min(48);
    for _ in 0..n {
        w.step();
    }
}

#[no_mangle]
pub extern "C" fn sim_clear_sfx() {
    let w = world_mut();
    w.sfx_flags = 0;
    w.hud.sfx_flags = 0.0;
}

#[no_mangle]
pub extern "C" fn sim_terrain_height(x: f32, z: f32) -> f32 {
    world_mut().ground_height(x, z)
}

// Opt-in snapshots include unrendered units (fog and transported squads).
// Only the live browser requests these, never the training workers.
#[no_mangle]
pub extern "C" fn sim_match_seed() -> u32 {
    world_mut().match_seed as u32
}

#[no_mangle]
pub extern "C" fn sim_team_hit_share(side: usize) -> f32 {
    let w = world_mut();
    let mut total = 0;
    let mut hit = 0;
    for i in 0..MAX_UNITS {
        if w.units.alive[i] && w.units.faction[i] as usize == side {
            total += 1;
            if w.recent_hit(i) > 0. { hit += 1; }
        }
    }
    hit as f32 / total.max(1) as f32
}

#[no_mangle]
pub extern "C" fn sim_sight_radius(kind: u8) -> f32 {
    UnitKind::from_u8(kind).map_or(0., fog::unit_vision_range)
}

#[no_mangle]
pub extern "C" fn sim_fire_radius(kind: u8) -> f32 {
    UnitKind::from_u8(kind).map_or(0., |k| {
        let stats = k.stats();
        stats.ground_range.max(stats.air_range)
    })
}

#[no_mangle]
pub extern "C" fn sim_direct_count(u: usize) -> usize {
    if u >= MAX_UNITS { return 0; }
    world_mut().direct_count(u)
}

#[no_mangle]
pub extern "C" fn sim_local_counts(u: usize) -> u32 {
    let [_,nearby,ahead] = world_mut().local_counts(u);
    nearby as u32 | ((ahead as u32) << 16)
}

#[no_mangle]
pub extern "C" fn sim_recent_hit(u: usize) -> f32 {
    if u >= MAX_UNITS { return 0.; }
    world_mut().recent_hit(u)
}

#[no_mangle]
pub extern "C" fn sim_unit_zone(i: usize) -> i32 {
    world_mut().assigned_zone(i).map_or(-1, |z| z as i32)
}

#[no_mangle]
pub extern "C" fn sim_zone_counts_ptr() -> *const u16 {
    let w = world_mut();
    w.zone_counts = Default::default();
    for i in 0..MAX_UNITS {
        if let Some(z) = w.assigned_zone(i) {
            w.zone_counts[w.units.faction[i] as usize + 2 * w.unit_seat[i]][z] += 1;
        }
    }
    w.zone_counts.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn sim_orders_log_ptr() -> *const f32 {
    world_mut().orders_log.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn sim_commander_mode(side: usize) -> u32 {
    world_mut().seat_mode(side%2,side/2) as u32
}

#[no_mangle]
pub extern "C" fn sim_diagnostics_ptr() -> *const f32 {
    let w = world_mut();
    let u = &w.units;
    let data = &mut w.diagnostics;
    data.clear();
    data.extend_from_slice(&[
        0.0, w.cmd_nn_enabled as u8 as f32, w.heli_nn_enabled as u8 as f32,
        w.fog_enabled as u8 as f32,
    ]);
    for i in 0..MAX_UNITS {
        if !u.alive[i] { continue; }
        let kind = u.kind[i];
        let stats = kind.stats();
        data.extend_from_slice(&[
            i as f32, w.spawn_tick[i] as f32, u.faction[i] as f32, kind as u8 as f32,
            u.x[i], u.y[i], u.z[i], u.vx[i], u.vz[i], u.speed_kmh[i], u.accel_ms2[i],
            u.effective_order(i) as u8 as f32, u.order_x[i], u.order_z[i], u.target_id[i] as f32,
            u.hp[i], stats.max_hp, u.ammo[i], stats.max_ammo, stats.radius,
            u.embarked_in[i] as f32, u.cargo_count[i] as f32, w.entrances[i].is_some() as u8 as f32,
            u.repair_fx[i], u.resupply_fx[i], u.selected[i] as u8 as f32,
            speed_limit(kind, u.x[i], u.z[i]) * 3.6, u.yaw[i].to_degrees(),
        ]);
        data[0] += 1.0;
    }
    data.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_hud_ptr() -> *const f32 {
    &world_mut().hud as *const HudSnapshot as *const f32
}

#[no_mangle]
pub extern "C" fn sim_hud_len() -> u32 {
    (core::mem::size_of::<HudSnapshot>() / core::mem::size_of::<f32>()) as u32
}

#[no_mangle]
pub extern "C" fn sim_roster_hp_ptr() -> *const f32 {
    world_mut().units.hp.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_roster_ammo_ptr() -> *const f32 {
    world_mut().units.ammo.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_roster_carrier(id: usize) -> i32 {
    let units = &world_mut().units;
    if id < MAX_UNITS && units.alive[id] { units.embarked_in[id] as i32 } else { -1 }
}

#[no_mangle]
pub extern "C" fn sim_extra_ammo_ptr() -> *const f32 {
    world_mut().units.extra_ammo.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn sim_render_units_ptr() -> *const f32 {
    world_mut().render_units.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_render_projectiles_ptr() -> *const f32 {
    world_mut().render_projectiles.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_render_particles_ptr() -> *const f32 {
    world_mut().render_particles.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_render_beams_ptr() -> *const f32 {
    world_mut().render_beams.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_render_zones_ptr() -> *const f32 {
    world_mut().render_zones.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_unit_speeds_ptr() -> *const f32 {
    world_mut().units.speed_kmh.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_unit_accels_ptr() -> *const f32 {
    world_mut().units.accel_ms2.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_clear_selection() {
    let w = world_mut();
    for i in 0..MAX_UNITS {
        w.units.selected[i] = false;
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_select_unit(id: u32, add: u32) {
    let w = world_mut();
    if add == 0 {
        for i in 0..MAX_UNITS {
            w.units.selected[i] = false;
        }
    }
    let idx = id as usize;
    if idx < MAX_UNITS
        && w.units.alive[idx]
        && w.units.faction[idx] == FACTION_BLUE
        && w.units.embarked_in[idx] < 0
    {
        w.units.selected[idx] = true;
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_select_all_of_kind(kind: u32) {
    let w = world_mut();
    let Some(k) = UnitKind::from_u8(kind as u8) else {
        return;
    };
    for i in 0..MAX_UNITS {
        w.units.selected[i] = w.units.alive[i]
            && w.units.faction[i] == FACTION_BLUE
            && w.units.embarked_in[i] < 0
            && w.units.kind[i] == k;
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_order_move(x: f32, z: f32, attack_move: u32, append: u32) {
    let w = world_mut();
    let mut selected_ids = [0usize; MAX_UNITS];
    let mut count = 0usize;
    for i in 0..MAX_UNITS {
        if w.units.alive[i]
            && w.units.selected[i]
            && w.units.faction[i] == FACTION_BLUE
            && w.units.order[i] != OrderKind::LeaveBattle
        {
            selected_ids[count] = i;
            count += 1;
        }
    }
    if count == 0 {
        return;
    }
    let house = w.standing_house(x,z);
    // Spread units in a clean 1km-scale tactical formation around destination
    let cols = ((count as f32).sqrt().ceil() as usize).max(1);
    let spacing = 16.0_f32;
    let order_kind = if attack_move != 0 {
        OrderKind::AttackMove
    } else {
        OrderKind::Move
    };
    for (idx, &u) in selected_ids[..count].iter().enumerate() {
        let r = idx / cols;
        let c = idx % cols;
        let ox = (c as f32 - (cols as f32 - 1.0) * 0.5) * spacing;
        let oz = (r as f32 - ((count-1)/cols) as f32 * 0.5) * spacing;
        let (gx,gz) = if let Some(h) = house.filter(|_| w.units.kind[u]==UnitKind::Infantry && attack_move==0) {
            (h.x,h.z)
        } else {
            (math::clamp_world(x+ox),math::clamp_world(z+oz))
        };
        if append!=0 && w.manual_path[u] && matches!(w.units.order[u],OrderKind::Move|OrderKind::AttackMove) {
            w.waypoints[u].push_back((order_kind,gx,gz));
        } else {
            w.waypoints[u].clear();
            w.start_leg(u,(order_kind,gx,gz));
        }
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_order_follow(target: usize) -> usize {
    let w = world_mut();
    let count = w.follow_selected(target);
    w.pack_render_buffers();
    count
}

#[no_mangle]
pub extern "C" fn sim_show_routes(enabled: u32) {
    let w = world_mut();
    w.show_routes = enabled != 0;
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_routes_ptr() -> *const f32 { world_mut().route_lines.as_ptr() }
#[no_mangle]
pub extern "C" fn sim_routes_len() -> usize { world_mut().route_lines.len() }
#[no_mangle]
pub extern "C" fn sim_visible_impacts_ptr() -> *const [f32;5] { world_mut().visible_impacts.as_ptr() }
#[no_mangle]
pub extern "C" fn sim_visible_impacts_len() -> usize { world_mut().visible_impacts.len() }
#[no_mangle]
pub extern "C" fn sim_interceptions_ptr() -> *const [f32;6] { world_mut().interceptions.as_ptr() }
#[no_mangle]
pub extern "C" fn sim_interceptions_len() -> usize { world_mut().interceptions.len() }
#[no_mangle]
pub extern "C" fn sim_craters_ptr() -> *const [f32;4] { world_mut().craters.as_ptr() }
#[no_mangle]
pub extern "C" fn sim_craters_len() -> usize { world_mut().craters.len() }
#[no_mangle]
pub extern "C" fn sim_wrecks_ptr() -> *const RenderUnit { world_mut().visible_wrecks.as_ptr() }
#[no_mangle]
pub extern "C" fn sim_wrecks_len() -> usize { world_mut().visible_wrecks.len() }

#[no_mangle]
pub extern "C" fn sim_order_attack_unit(target_id: u32) -> u32 {
    let w = world_mut();
    let tid = target_id as usize;
    if tid >= MAX_UNITS || !w.units.alive[tid] || w.units.faction[tid] == FACTION_BLUE {
        return 0;
    }
    let mut issued = 0;
    for i in 0..MAX_UNITS {
        if w.units.alive[i] && w.units.selected[i] && w.units.faction[i] == FACTION_BLUE {
            if w.units.kind[i] == UnitKind::SupportVehicle || !w.can_engage(w.units.kind[i], w.units.kind[tid]) {
                continue;
            }
            issued += 1;
            w.units.order[i] = OrderKind::AttackUnit;
            w.units.target_id[i] = tid as i16;
        }
    }
    w.pack_render_buffers();
    issued
}

/// Smart right-click on friendly unit:
/// - Selected Infantry right-clicking a friendly TransportHeli -> Board!
/// - Selected TransportHeli right-clicking a friendly Infantry -> Fly to pick up!
/// - Selected damaged/low-ammo unit right-clicking a SupportVehicle -> ResupplyAt!
#[no_mangle]
pub extern "C" fn sim_order_interact_friendly(target_id: u32) {
    let w = world_mut();
    let tid = target_id as usize;
    if tid >= MAX_UNITS || !w.units.alive[tid] || w.units.faction[tid] != FACTION_BLUE {
        return;
    }
    let tkind = w.units.kind[tid];
    for i in 0..MAX_UNITS {
        if !w.units.alive[i]
            || !w.units.selected[i]
            || w.units.faction[i] != FACTION_BLUE
            || i == tid
            || w.units.order[i] == OrderKind::LeaveBattle
        {
            continue;
        }
        match (w.units.kind[i], tkind) {
            (UnitKind::Infantry, UnitKind::TransportHeli | UnitKind::Stryker) => {
                w.units.order[i] = OrderKind::BoardTransport;
                w.units.target_id[i] = tid as i16;
            }
            (UnitKind::TransportHeli | UnitKind::Stryker, UnitKind::Infantry) => {
                w.units.order[i] = OrderKind::PickupInfantry;
                w.units.target_id[i] = tid as i16;
            }
            (_, UnitKind::SupportVehicle) => {
                if w.units.order[tid] != OrderKind::LeaveBattle && w.units.ammo[tid] > 0.05 {
                    w.units.order[i] = OrderKind::ResupplyAt;
                    w.units.target_id[i] = tid as i16;
                }
            }
            _ => {
                w.units.order[i] = OrderKind::Move;
                w.units.order_x[i] = w.units.x[tid];
                w.units.order_z[i] = w.units.z[tid];
                w.units.target_id[i] = -1;
            }
        }
    }
    w.pack_render_buffers();
}

/// Keep a manual unload in force until its passengers have disembarked.
#[no_mangle]
pub extern "C" fn sim_order_unload(use_pos: u32, x: f32, z: f32) {
    let w = world_mut();
    for i in 0..MAX_UNITS {
        if w.units.alive[i]
            && w.units.selected[i]
            && w.units.faction[i] == FACTION_BLUE
            && w.units.kind[i].is_transport()
            && w.units.cargo_count[i] > 0
        {
            w.units.unload_ticks[i] = 0;
            let dest = if use_pos != 0 {
                (math::clamp_world(x), math::clamp_world(z))
            } else {
                (w.units.x[i], w.units.z[i])
            };
            w.waypoints[i].clear();
            w.start_leg(i, (OrderKind::UnloadAt, dest.0, dest.1));
        }
    }
    w.pack_render_buffers();
}

/// Order selected Transport Helicopters to pick up the nearest friendly Infantry squad automatically.
#[no_mangle]
pub extern "C" fn sim_order_load_nearest() {
    let w = world_mut();
    for i in 0..MAX_UNITS {
        if w.units.alive[i]
            && w.units.selected[i]
            && w.units.faction[i] == FACTION_BLUE
            && w.units.kind[i].is_transport()
            && (w.units.cargo_count[i] as usize) < cargo_limit()
        {
            let mut best_inf: i16 = -1;
            let mut best_d2 = f32::MAX;
            for j in 0..MAX_UNITS {
                if w.units.alive[j]
                    && w.units.faction[j] == FACTION_BLUE
                    && w.units.kind[j] == UnitKind::Infantry
                    && w.units.embarked_in[j] < 0
                {
                    let dx = w.units.x[j] - w.units.x[i];
                    let dz = w.units.z[j] - w.units.z[i];
                    let d2 = dx * dx + dz * dz;
                    if d2 < best_d2 {
                        best_d2 = d2;
                        best_inf = j as i16;
                    }
                }
            }
            if best_inf >= 0 {
                w.units.order[i] = OrderKind::PickupInfantry;
                w.units.target_id[i] = best_inf;
            }
        }
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_order_stop() {
    let w = world_mut();
    for i in 0..MAX_UNITS {
        if w.units.alive[i]
            && w.units.selected[i]
            && w.units.faction[i] == FACTION_BLUE
            && w.units.order[i] != OrderKind::LeaveBattle
        {
            w.zone_assignment[i] = u8::MAX;
            w.units.order[i] = OrderKind::Idle;
            w.units.target_id[i] = -1;
        }
    }
    w.pack_render_buffers();
}

// An existing vehicle ID, or -(kind + 1) for a bundled vehicle.
#[no_mangle]
pub extern "C" fn sim_infantry_ride() -> i32 {
    match world_mut().infantry_ride(FACTION_BLUE) {
        InfantryRide::Seat(i) => i as i32,
        InfantryRide::Buy(kind) => -(kind as i32 + 1),
    }
}

#[no_mangle]
pub extern "C" fn sim_produce(kind: u32) -> i32 {
    let Some(k) = UnitKind::from_u8(kind as u8) else {
        return -10;
    };
    let w = world_mut();
    let res = w.try_produce_unit(FACTION_BLUE, k);
    w.pack_render_buffers();
    res
}

#[no_mangle]
pub extern "C" fn sim_set_paused(p: u32) {
    let w = world_mut();
    w.paused = p != 0;
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_set_speed(speed: f32) {
    let w = world_mut();
    w.sim_speed = speed.clamp(0.5, 16.0);
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_set_ai_blue(enabled: u32) {
    let w = world_mut();
    if w.ai_blue_enabled != (enabled != 0) && !w.cmd_nn_enabled {
        for i in 0..w.commanders { w.orders_log[2*i]=Default::default(); }
    }
    w.ai_blue_enabled = enabled != 0;
    w.pack_render_buffers();
}

// Read-only viewpoint. It never transfers ownership or issues orders.
#[no_mangle]
pub extern "C" fn sim_tank_view(id: i32) -> f32 { sim_vehicle_view(id) }

#[no_mangle]
pub extern "C" fn sim_vehicle_view(id: i32) -> f32 {
    let w=world_mut();
    let i=id as usize;
    w.camera_observer=if i<MAX_UNITS && w.units.alive[i] &&
        (w.units.kind[i]==UnitKind::Tank || w.units.kind[i].is_air()) &&
        (w.units.faction[i]==FACTION_BLUE || !w.fog_enabled) {
        Some((i,w.record_id[i]))
    } else { None };
    w.pack_render_buffers();
    if w.camera_observer.is_some() { fog::unit_eye_height(w.units.kind[i]) } else { 0. }
}

#[no_mangle]
pub extern "C" fn sim_set_fog_enabled(enabled: u32) {
    let w = world_mut();
    w.fog_enabled = enabled != 0;
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn sim_fog_ptr() -> *const u8 {
    world_mut().display_fog.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_fog_grid() -> u32 {
    FOG_GRID as u32
}

#[no_mangle]
pub extern "C" fn sim_lanes_ptr() -> *const f32 { world_mut().lanes.as_ptr().cast() }
#[no_mangle]
pub extern "C" fn sim_lanes_len() -> usize { world_mut().lanes.len() }

#[no_mangle]
pub extern "C" fn sim_forests_ptr() -> *const f32 { world_mut().forests.as_ptr() as *const f32 }

#[no_mangle]
pub extern "C" fn sim_forests_len() -> usize { obstacles::FOREST_COUNT }

#[no_mangle]
pub extern "C" fn sim_building_stages_ptr() -> *const u8 {
    world_mut().building_stages.as_ptr()
}

#[no_mangle]
pub extern "C" fn sim_obstacles_ptr() -> *const f32 {
    world_mut().obstacles.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn sim_obstacles_len() -> u32 {
    world_mut().obstacle_len as u32
}

// Live match controllers are isolated from both trainers and lab previews.
#[no_mangle]
pub extern "C" fn sim_matchup(enabled: u32) {
    let w = world_mut();
    w.orders_log = Default::default();
    w.overrides.clear();
    w.matchup = (enabled != 0).then(Box::default);
    w.set_team_size(1);
    w.cmd_nn_enabled = false;
    w.heli_nn_enabled = false;
    w.cmd_telemetry.enabled = 0.;
    w.nn_telemetry.enabled = 0.;
    w.ai_timer = [0.; 2];
}

#[no_mangle]
pub extern "C" fn sim_records_ptr() -> *const f32 { world_mut().records.as_ptr().cast() }
#[no_mangle]
pub extern "C" fn sim_records_len() -> usize { world_mut().records.len() }
#[no_mangle]
pub extern "C" fn sim_record_id(i: usize) -> usize { world_mut().record_id[i] }
#[no_mangle]
pub extern "C" fn sim_manual_path(id: usize) -> u32 {
    let w = world_mut();
    (id < MAX_UNITS && w.units.alive[id] && w.manual_path[id]) as u32
}

#[no_mangle]
pub extern "C" fn sim_choice(key: usize) -> i32 {
    world_mut().overrides.get(&key).map_or(-1, |c| c.choice)
}

// Keys below MAX_UNITS are individual slots. The remaining keys are team categories.
#[no_mangle]
pub extern "C" fn sim_choose(key: usize, choice: i32, hidden: usize) -> *mut f32 {
    let w = world_mut();
    if key >= MAX_UNITS + 2*NUM_UNIT_KINDS || (choice != 0 && choice != -1 && !matches!(hidden,8|12|16)) {
        return core::ptr::null_mut();
    }
    for i in 0..MAX_UNITS {
        if !w.units.alive[i] || w.manual_path[i] { continue; }
        let f=w.units.faction[i] as usize;
        if key!=i && (key!=MAX_UNITS+f*NUM_UNIT_KINDS+w.units.kind[i] as usize || w.overrides.contains_key(&i)) {continue;}
        w.zone_assignment[i] = u8::MAX;
        w.ai_timer[f]=0.;
        if matches!(w.units.order[i], OrderKind::Move | OrderKind::AttackMove) {
            w.units.order[i]=OrderKind::Idle;
            w.units.target_id[i]=-1;
            w.routes[i]=Default::default();
        }
    }
    if choice == -1 { w.overrides.remove(&key); return core::ptr::null_mut(); }
    let brain=(choice!=0).then(|| HeliBrain{hidden,weights:[0.;NN_MAX_WEIGHTS]});
    w.overrides.insert(key,ControllerOverride{choice,brain});
    w.overrides.get_mut(&key).unwrap().brain.as_mut().map_or(core::ptr::null_mut(),|b| b.weights.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn sim_team_network(side: usize, slot: usize, hidden: usize) -> *mut f32 {
    team_network(world_mut(), side, slot, hidden)
}

// Change one live commander without resetting the world, opening purchases,
// unit overrides, or the other commander's history.
#[no_mangle]
pub extern "C" fn sim_switch_commander(index: usize, hidden: usize) -> *mut f32 {
    let w = world_mut();
    if index>=2*w.commanders || !matches!(hidden, 0 | 8 | 12 | 16) { return core::ptr::null_mut(); }
    let side=index%2;
    if index>=2 {
        w.orders_log[index]=Default::default();
        w.ai_timer[side]=0.;
        return team_network(w,side,NUM_UNIT_KINDS+index/2,hidden);
    }
    let teams = w.matchup.get_or_insert_with(Default::default);
    if side == 1 && w.cmd_nn_enabled {
        // Keep the Lab's live Blue commander and its history when Red joins.
        teams[0].commander = Some(w.cmd_brain);
        w.cmd_nn_enabled = false;
        w.ai_blue_enabled = true;
    }
    w.orders_log[side] = Default::default();
    w.ai_timer[side] = 0.;
    if side == 0 {
        w.cmd_nn_enabled = false;
        w.cmd_telemetry.enabled = 0.;
    }
    team_network(w, side, NUM_UNIT_KINDS, hidden)
}

#[no_mangle]
pub extern "C" fn worker_matchup(enabled: u32) {
    let w=&mut worker_mut().world;
    w.matchup = (enabled != 0).then(Box::default);
    w.set_team_size(1);
}

#[no_mangle]
pub extern "C" fn sim_team_size(worker:u32,size:usize) {
    let w=if worker==0 {world_mut()} else {&mut worker_mut().world};
    if w.matchup.is_some() { w.set_team_size(size); }
}

#[no_mangle]
pub extern "C" fn sim_unit_commander(i:usize)->usize {
    world_mut().unit_seat.get(i).copied().unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn sim_map_km()->usize {
    math::MAP_KM
}

// Match setup is applied after the starting formation is spawned. The
// worker retains the choice across candidates, but resets completion per trial.
#[no_mangle]
pub extern "C" fn sim_first_buy(worker:u32, side:usize, kind:u8) {
    let w=if worker==0 {world_mut()} else {&mut worker_mut().world};
    if let Some(team)=w.matchup.as_mut().and_then(|teams|teams.get_mut(side)) {
        team.first_buy=UnitKind::from_u8(kind);
    }
}

#[no_mangle]
pub extern "C" fn sim_always_one(worker:u32, side:usize, row:usize, kind:u8) {
    let w=if worker==0 {world_mut()} else {&mut worker_mut().world};
    if let Some(slot)=w.matchup.as_mut().and_then(|teams|teams.get_mut(side))
        .and_then(|team|team.always_one.get_mut(row)) {
        *slot=UnitKind::from_u8(kind);
    }
}

#[no_mangle]
pub extern "C" fn worker_team_network(side: usize, slot: usize, hidden: usize) -> *mut f32 {
    team_network(&mut worker_mut().world, side, slot, hidden)
}

fn team_network(world: &mut World, side: usize, slot: usize, hidden: usize) -> *mut f32 {
    let Some(team) = world.matchup.as_mut().and_then(|m| m.get_mut(side)) else {
        return core::ptr::null_mut();
    };
    if !matches!(hidden, 0 | 8 | 12 | 16) { return core::ptr::null_mut(); }
    if slot >= NUM_UNIT_KINDS {
        let commander=if slot==NUM_UNIT_KINDS { &mut team.commander }
            else if let Some(partner)=team.partners.get_mut(slot-NUM_UNIT_KINDS-1) { partner }
            else { return core::ptr::null_mut(); };
        if hidden == 0 { *commander = None; return core::ptr::null_mut(); }
        return commander.insert(CommanderBrain {
            hidden, weights: [0.; CMD_MAX_WEIGHTS]
        }).weights.as_mut_ptr();
    }
    team.scripted[slot] = hidden == 0;
    if hidden == 0 { team.pilots[slot] = None; return core::ptr::null_mut(); }
    team.pilots[slot].insert(HeliBrain {
        hidden, weights: [0.; NN_MAX_WEIGHTS]
    }).weights.as_mut_ptr()
}

// A test deployment edits the live copy only. Neither the champion nor its
// population doubles as a staging buffer for a saved network.
#[no_mangle]
pub extern "C" fn sim_live_network_ptr(commander: u32, hidden: usize) -> *mut f32 {
    let w = world_mut();
    if commander != 0 {
        if hidden != 0 {
            w.orders_log[0] = Default::default();
            w.cmd_brain.hidden = hidden.clamp(4,16);
            w.cmd_nn_enabled = true;
            w.cmd_telemetry.enabled = 1.;
            w.cmd_telemetry.hidden_size = w.cmd_brain.hidden as f32;
            w.cmd_telemetry.weight_count = CommanderBrain::weight_count(w.cmd_brain.hidden) as f32;
        }
        w.cmd_brain.weights.as_mut_ptr()
    } else {
        if hidden != 0 {
            w.heli_brain.hidden = hidden.clamp(4,16);
            w.heli_nn_enabled = true;
            w.nn_telemetry.enabled = 1.;
            w.nn_telemetry.hidden_size = w.heli_brain.hidden as f32;
            w.nn_telemetry.weight_count = HeliBrain::weight_count(w.heli_brain.hidden) as f32;
        }
        w.heli_brain.weights.as_mut_ptr()
    }
}

// === Attack Helicopter Neural Network & Evolutionary Training Lab C-ABI Exports ===

#[no_mangle]
pub extern "C" fn nn_set_heli_enabled(enabled: u32) {
    let w = world_mut();
    w.heli_nn_enabled = enabled != 0;
    if w.heli_nn_enabled {
        w.heli_brain = trainer_mut().best_brain;
    }
    w.nn_telemetry.enabled = if w.heli_nn_enabled { 1.0 } else { 0.0 };
}

#[no_mangle]
pub extern "C" fn nn_telemetry_ptr() -> *const f32 {
    &world_mut().nn_telemetry as *const NnTelemetry as *const f32
}

#[no_mangle]
pub extern "C" fn nn_telemetry_len() -> u32 {
    (core::mem::size_of::<NnTelemetry>() / core::mem::size_of::<f32>()) as u32
}

#[no_mangle]
pub extern "C" fn nn_best_weights_ptr() -> *mut f32 {
    trainer_mut().best_brain.weights.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn nn_best_weights_len() -> u32 {
    HeliBrain::weight_count(trainer_mut().best_brain.hidden) as u32
}

#[no_mangle]
pub extern "C" fn nn_apply_imported_weights(hidden_size: u32) {
    let t = trainer_mut();
    let copy = t.best_brain.weights;
    let h = hidden_size.clamp(4, 16) as usize;
    t.load_best_weights(h, &copy[..NN_MAX_WEIGHTS]);
    let w = world_mut();
    w.heli_brain = t.best_brain;
    w.nn_telemetry.hidden_size = h as f32;
    w.nn_telemetry.weight_count = HeliBrain::weight_count(h) as f32;
}

#[no_mangle]
pub extern "C" fn nn_finalize_restore(history_len: u32) {
    let t = trainer_mut();
    let hlen = (history_len as usize).min(crate::trainer::MAX_HISTORY);
    t.history_len = hlen;
    t.eval_idx = 0;
    t.status.eval_index = 0.0;
    t.status.history_len = hlen as f32;
    t.status.pop_size = t.cfg.pop_size as f32;
    t.status.weight_count = HeliBrain::weight_count(t.best_brain.hidden) as f32;
}

#[no_mangle]
pub extern "C" fn trainer_set_config(
    scenario: u32,
    pop_size: u32,
    hidden_size: u32,
    elite_count: u32,
    eval_ticks: u32,
    mutation_rate: f32,
    mutation_sigma: f32,
    w_armor_kill: f32,
    w_damage: f32,
    w_survival: f32,
    w_resupply: f32,
    w_zone_score: f32,
    w_standoff: f32,
    w_capture: f32,
) {
    let t = trainer_mut();
    let prev_hidden = t.cfg.hidden_size;
    t.cfg.scenario = scenario.min(1);
    t.cfg.pop_size = pop_size.clamp(6, 48);
    t.cfg.hidden_size = hidden_size.clamp(4, 16);
    t.cfg.elite_count = elite_count.clamp(1, 8);
    t.cfg.eval_ticks = eval_ticks.clamp(300, 2400);
    t.cfg.mutation_rate = mutation_rate.clamp(0.02, 0.80);
    t.cfg.mutation_sigma = mutation_sigma.clamp(0.02, 1.20);
    t.cfg.w_armor_kill = w_armor_kill;
    t.cfg.w_damage = w_damage;
    t.cfg.w_survival = w_survival;
    t.cfg.w_resupply = w_resupply;
    t.cfg.w_zone_score = w_zone_score;
    t.cfg.w_standoff = w_standoff;
    t.cfg.w_capture = w_capture.max(0.);

    if t.cfg.hidden_size != prev_hidden {
        let seed = t.rng.next_u64();
        t.reset_population(t.cfg.hidden_size, seed);
    } else {
        t.status.pop_size = t.cfg.pop_size as f32;
        t.status.weight_count = HeliBrain::weight_count(t.cfg.hidden_size as usize) as f32;
    }
}

#[no_mangle]
pub extern "C" fn trainer_reset(hidden_size: u32, seed: u32) {
    let t = trainer_mut();
    t.reset_population(hidden_size, (seed as u64) | 1);
    let w = world_mut();
    w.heli_brain = t.best_brain;
}

#[no_mangle]
pub extern "C" fn trainer_step_batch(batch: u32) -> u32 {
    let t = trainer_mut();
    let gen_done = t.step_batch(batch);
    if gen_done != 0 {
        let w = world_mut();
        if w.heli_nn_enabled {
            w.heli_brain = t.best_brain;
        }
    }
    gen_done
}

#[no_mangle]
pub extern "C" fn trainer_run_exam(runs: u32) {
    trainer_mut().run_exam(runs);
}

#[no_mangle]
pub extern "C" fn trainer_deploy_best_to_world() {
    let best = trainer_mut().best_brain;
    let w = world_mut();
    w.heli_brain = best;
    w.heli_nn_enabled = true;
    w.nn_telemetry.enabled = 1.0;
    w.nn_telemetry.hidden_size = best.hidden as f32;
    w.nn_telemetry.weight_count = HeliBrain::weight_count(best.hidden) as f32;
}

/// Launch live 3D battlefield with the trained Attack Helicopter neural brain piloting Blue Attack Helis!
#[no_mangle]
pub extern "C" fn trainer_watch_live(scenario: u32, seed: u32) {
    let best = trainer_mut().best_brain;
    let w = world_mut();
    w.reset_in_place(seed as u64);
    if scenario == 0 {
        setup_heli_drill_world(w);
    }
    w.update_fog_of_war(true);
    w.fog_blue_smooth.copy_from_slice(&w.fog_blue);
    w.ai_blue_enabled = true;
    w.heli_nn_enabled = true;
    w.heli_brain = best;
    w.nn_telemetry.enabled = 1.0;
    w.nn_telemetry.hidden_size = best.hidden as f32;
    w.nn_telemetry.weight_count = HeliBrain::weight_count(best.hidden) as f32;
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn trainer_status_ptr() -> *const f32 {
    &trainer_mut().status as *const TrainerStatus as *const f32
}

#[no_mangle]
pub extern "C" fn trainer_status_len() -> u32 {
    (core::mem::size_of::<TrainerStatus>() / core::mem::size_of::<f32>()) as u32
}

#[no_mangle]
pub extern "C" fn trainer_history_ptr() -> *const f32 {
    trainer_mut().history.as_ptr()
}

#[no_mangle]
pub extern "C" fn trainer_pop_fitness_ptr() -> *const f32 {
    trainer_mut().last_sorted_fitness.as_ptr()
}

#[no_mangle]
pub extern "C" fn trainer_exam_details_ptr() -> *const f32 {
    trainer_mut().exam_details.as_ptr()
}

// === Armata-style Strategic Commander Neural Network & Evolutionary Lab C-ABI Exports ===

#[no_mangle]
pub extern "C" fn cmd_set_enabled(enabled: u32) {
    let w = world_mut();
    w.orders_log[0] = Default::default();
    w.cmd_nn_enabled = enabled != 0;
    if w.cmd_nn_enabled {
        w.cmd_brain = cmd_trainer_mut().best_brain;
    }
    w.cmd_telemetry.enabled = if w.cmd_nn_enabled { 1.0 } else { 0.0 };
}

#[no_mangle]
pub extern "C" fn cmd_telemetry_ptr() -> *const f32 {
    &world_mut().cmd_telemetry as *const CmdTelemetry as *const f32
}

#[no_mangle]
pub extern "C" fn cmd_telemetry_len() -> u32 {
    (core::mem::size_of::<CmdTelemetry>() / core::mem::size_of::<f32>()) as u32
}

#[no_mangle]
pub extern "C" fn cmd_best_weights_ptr() -> *mut f32 {
    cmd_trainer_mut().best_brain.weights.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn cmd_best_weights_len() -> u32 {
    CommanderBrain::weight_count(cmd_trainer_mut().best_brain.hidden) as u32
}

#[no_mangle]
pub extern "C" fn cmd_apply_imported_weights(hidden_size: u32) {
    let t = cmd_trainer_mut();
    let copy = t.best_brain.weights;
    let h = hidden_size.clamp(4, 16) as usize;
    t.load_best_weights(h, &copy[..CMD_MAX_WEIGHTS]);
    let w = world_mut();
    w.cmd_brain = t.best_brain;
    w.cmd_telemetry.hidden_size = h as f32;
    w.cmd_telemetry.weight_count = CommanderBrain::weight_count(h) as f32;
}

#[no_mangle]
pub extern "C" fn cmd_finalize_restore(history_len: u32) {
    let t = cmd_trainer_mut();
    let hlen = (history_len as usize).min(crate::commander::CMD_MAX_HISTORY);
    t.history_len = hlen;
    t.eval_idx = 0;
    t.status.eval_index = 0.0;
    t.status.history_len = hlen as f32;
    t.status.pop_size = t.cfg.pop_size as f32;
    t.status.weight_count = CommanderBrain::weight_count(t.best_brain.hidden) as f32;
}

#[no_mangle]
pub extern "C" fn cmd_trainer_set_config(
    scenario: u32,
    pop_size: u32,
    hidden_size: u32,
    elite_count: u32,
    eval_ticks: u32,
    mutation_rate: f32,
    mutation_sigma: f32,
    w_zone_control: f32,
    w_score_lead: f32,
    w_attrition: f32,
    w_survival: f32,
    w_economy: f32,
    w_win_bonus: f32,
    w_capture: f32,
) {
    let t = cmd_trainer_mut();
    let prev_hidden = t.cfg.hidden_size;
    t.cfg.scenario = scenario.min(1);
    t.cfg.pop_size = pop_size.clamp(6, 48);
    t.cfg.hidden_size = hidden_size.clamp(4, 16);
    t.cfg.elite_count = elite_count.clamp(1, 8);
    t.cfg.eval_ticks = eval_ticks.clamp(600, 3600);
    t.cfg.mutation_rate = mutation_rate.clamp(0.02, 0.80);
    t.cfg.mutation_sigma = mutation_sigma.clamp(0.02, 1.20);
    t.cfg.w_zone_control = w_zone_control;
    t.cfg.w_score_lead = w_score_lead;
    t.cfg.w_attrition = w_attrition;
    t.cfg.w_survival = w_survival;
    t.cfg.w_economy = w_economy;
    t.cfg.w_win_bonus = w_win_bonus;
    t.cfg.w_capture = w_capture.max(0.);
    t.status.pop_size = t.cfg.pop_size as f32;
    if prev_hidden != t.cfg.hidden_size {
        let seed = t.rng.next_u64() | 1;
        t.reset_population(t.cfg.hidden_size, seed);
    }
}

#[no_mangle]
pub extern "C" fn cmd_trainer_reset(hidden_size: u32, seed: u32) {
    cmd_trainer_mut().reset_population(hidden_size, (seed as u64) | 1);
}

#[no_mangle]
pub extern "C" fn cmd_trainer_step_batch(batch: u32) -> u32 {
    cmd_trainer_mut().step_batch(batch)
}

#[no_mangle]
pub extern "C" fn cmd_trainer_run_exam(runs: u32) {
    cmd_trainer_mut().run_exam(runs);
}

#[no_mangle]
pub extern "C" fn cmd_trainer_deploy_best_to_world() {
    let best = cmd_trainer_mut().best_brain;
    let w = world_mut();
    w.cmd_brain = best;
    w.orders_log[0] = Default::default();
    w.cmd_nn_enabled = true;
    w.cmd_telemetry.enabled = 1.0;
    w.cmd_telemetry.hidden_size = best.hidden as f32;
    w.cmd_telemetry.weight_count = CommanderBrain::weight_count(best.hidden) as f32;
}

/// Launch live 3D 1x1 km battle with the evolved Commander Network commanding all of Vanguard!
#[no_mangle]
pub extern "C" fn cmd_trainer_watch_live(keep_heli_nn: u32, seed: u32) {
    let best = cmd_trainer_mut().best_brain;
    let heli_best = trainer_mut().best_brain;
    let w = world_mut();
    w.reset_in_place(seed as u64);
    w.update_fog_of_war(true);
    w.fog_blue_smooth.copy_from_slice(&w.fog_blue);
    w.ai_blue_enabled = false;
    w.cmd_nn_enabled = true;
    w.cmd_brain = best;
    w.cmd_telemetry.enabled = 1.0;
    w.cmd_telemetry.hidden_size = best.hidden as f32;
    w.cmd_telemetry.weight_count = CommanderBrain::weight_count(best.hidden) as f32;
    if keep_heli_nn != 0 {
        w.heli_nn_enabled = true;
        w.heli_brain = heli_best;
        w.nn_telemetry.enabled = 1.0;
    }
    w.pack_render_buffers();
}

#[no_mangle]
pub extern "C" fn cmd_trainer_status_ptr() -> *const f32 {
    &cmd_trainer_mut().status as *const CmdTrainerStatus as *const f32
}

#[no_mangle]
pub extern "C" fn cmd_trainer_status_len() -> u32 {
    (core::mem::size_of::<CmdTrainerStatus>() / core::mem::size_of::<f32>()) as u32
}

#[no_mangle]
pub extern "C" fn cmd_trainer_history_ptr() -> *const f32 {
    cmd_trainer_mut().history.as_ptr()
}

#[no_mangle]
pub extern "C" fn cmd_trainer_pop_fitness_ptr() -> *const f32 {
    cmd_trainer_mut().last_sorted_fitness.as_ptr()
}

#[no_mangle]
pub extern "C" fn cmd_trainer_exam_details_ptr() -> *const f32 {
    cmd_trainer_mut().exam_details.as_ptr()
}

// === Multi-Core Web Worker Parallel Evaluation C-ABI Exports ===

#[no_mangle]
pub extern "C" fn worker_weights_ptr() -> *mut f32 {
    worker_mut().weights.as_mut_ptr()
}

#[no_mangle]
pub extern "C" fn worker_result_ptr() -> *const f32 {
    worker_mut().result.as_ptr()
}

#[no_mangle]
pub extern "C" fn worker_full_match(enabled: u32) {
    let w = &mut worker_mut().world;
    w.full_evaluation = enabled != 0;
    if w.full_evaluation {
        w.ignore_match_end = false;
        w.heli_stop = 0;
    }
}

#[no_mangle]
pub extern "C" fn worker_elapsed_ticks() -> u32 { worker_mut().world.tick }

#[no_mangle]
pub extern "C" fn worker_end_policy(match_end: u32, heli_stop: u32) {
    let w = &mut worker_mut().world;
    w.ignore_match_end = match_end == 0;
    w.heli_stop = heli_stop.min(2) as u8;
}

#[no_mangle]
pub extern "C" fn worker_set_heli_config(
    scenario: u32,
    hidden_size: u32,
    eval_ticks: u32,
    w_armor_kill: f32,
    w_damage: f32,
    w_survival: f32,
    w_resupply: f32,
    w_zone_score: f32,
    w_standoff: f32,
    w_capture: f32,
) {
    let w = worker_mut();
    w.heli_cfg.scenario = scenario.min(1);
    w.heli_cfg.hidden_size = hidden_size.clamp(4, 16);
    w.heli_cfg.eval_ticks = eval_ticks.clamp(300, 2400);
    w.heli_cfg.w_armor_kill = w_armor_kill;
    w.heli_cfg.w_damage = w_damage;
    w.heli_cfg.w_survival = w_survival;
    w.heli_cfg.w_resupply = w_resupply;
    w.heli_cfg.w_zone_score = w_zone_score;
    w.heli_cfg.w_standoff = w_standoff;
    w.heli_cfg.w_capture = w_capture.max(0.);
}

#[no_mangle]
pub extern "C" fn worker_set_cmd_config(
    scenario: u32,
    hidden_size: u32,
    eval_ticks: u32,
    w_zone_control: f32,
    w_score_lead: f32,
    w_attrition: f32,
    w_survival: f32,
    w_economy: f32,
    w_win_bonus: f32,
    w_capture: f32,
) {
    let w = worker_mut();
    w.cmd_cfg.scenario = scenario.min(1);
    w.cmd_cfg.hidden_size = hidden_size.clamp(4, 16);
    w.cmd_cfg.eval_ticks = eval_ticks.clamp(600, 3600);
    w.cmd_cfg.w_zone_control = w_zone_control;
    w.cmd_cfg.w_score_lead = w_score_lead;
    w.cmd_cfg.w_attrition = w_attrition;
    w.cmd_cfg.w_survival = w_survival;
    w.cmd_cfg.w_economy = w_economy;
    w.cmd_cfg.w_win_bonus = w_win_bonus;
    w.cmd_cfg.w_capture = w_capture.max(0.);
}

#[no_mangle]
pub extern "C" fn worker_eval_heli(hidden_size: u32, seed_lo: u32, seed_hi: u32) {
    evaluate_worker(hidden_size, seed_lo, seed_hi, false);
}

#[no_mangle]
pub extern "C" fn worker_trace_ptr() -> *const f32 { worker_mut().trace.as_ptr() }

#[no_mangle]
pub extern "C" fn worker_trace_len() -> usize { worker_mut().trace.len() }

#[no_mangle]
pub extern "C" fn worker_eval_traced(hidden_size: u32, seed_lo: u32, seed_hi: u32) {
    evaluate_worker(hidden_size, seed_lo, seed_hi, true);
}

// Explicit map seeds fit in one word. Retain historical two-word evaluation seeds.
fn worker_seed(lo: u32, hi: u32) -> u64 {
    if hi == 0 {
        lo as u64
    } else {
        ((hi as u64) << 32) | (lo as u64) | 1
    }
}

fn evaluate_worker(hidden_size: u32, seed_lo: u32, seed_hi: u32, traced: bool) {
    let ws = worker_mut();
    let h = hidden_size.clamp(4, 16) as usize;
    let mut brain = HeliBrain {
        hidden: h,
        weights: [0.0; NN_MAX_WEIGHTS],
    };
    let n = HeliBrain::weight_count(h).min(NN_MAX_WEIGHTS);
    brain.weights[..n].copy_from_slice(&ws.weights[..n]);
    let seed = worker_seed(seed_lo, seed_hi);
    ws.trace.clear();
    let m = if traced {
        let trace = &mut ws.trace;
        trainer::evaluate_observed(&mut ws.world, &brain, &ws.heli_cfg, seed, |world, tick| {
            let u = &world.units;
            for i in 0..MAX_UNITS {
                if trace.len() >= 256 * 13 { break; }
                if u.alive[i] && u.faction[i] == FACTION_BLUE && u.kind[i] == UnitKind::AttackHeli {
                    trace.extend_from_slice(&[tick as f32, i as f32, world.spawn_tick[i] as f32,
                        u.x[i], u.y[i], u.z[i], u.hp[i], u.ammo[i], u.extra_ammo[i][0],
                        u.extra_ammo[i][1], u.effective_order(i) as u8 as f32, u.repair_fx[i], u.resupply_fx[i]]);
                }
            }
        })
    } else {
        evaluate_heli_brain(&mut ws.world, &brain, &ws.heli_cfg, seed)
    };
    ws.result[0] = m.fitness;
    ws.result[1] = m.armor_kills;
    ws.result[2] = m.heli_damage;
    ws.result[3] = m.survival;
    ws.result[4] = m.resupplies;
    ws.result[5] = m.score_lead;
    ws.result[6] = if m.won { 1.0 } else { 0.0 };
    for i in 0..7 {
        ws.result[7 + i] = m.comp[i];
    }
}

#[no_mangle]
pub extern "C" fn worker_eval_cmd(hidden_size: u32, seed_lo: u32, seed_hi: u32) {
    let ws = worker_mut();
    let h = hidden_size.clamp(4, 16) as usize;
    let mut brain = CommanderBrain {
        hidden: h,
        weights: [0.0; CMD_MAX_WEIGHTS],
    };
    let n = CommanderBrain::weight_count(h).min(CMD_MAX_WEIGHTS);
    brain.weights[..n].copy_from_slice(&ws.weights[..n]);
    let seed = worker_seed(seed_lo, seed_hi);
    let m = evaluate_commander_brain(&mut ws.world, &brain, &ws.cmd_cfg, seed);
    ws.result[0] = m.fitness;
    ws.result[1] = m.zones_held;
    ws.result[2] = m.score_lead;
    ws.result[3] = m.force_ratio;
    ws.result[4] = m.refunds;
    ws.result[5] = if m.won { 1.0 } else { 0.0 };
    for i in 0..7 {
        ws.result[6 + i] = m.comp[i];
    }
}

#[no_mangle]
pub extern "C" fn trainer_gen_seed_lo() -> u32 {
    trainer_mut().gen_seed as u32
}

#[no_mangle]
pub extern "C" fn trainer_gen_seed_hi() -> u32 {
    (trainer_mut().gen_seed >> 32) as u32
}

#[no_mangle]
pub extern "C" fn trainer_pop_weights_ptr(idx: u32) -> *const f32 {
    let t = trainer_mut();
    let i = (idx as usize).min(crate::trainer::MAX_POP - 1);
    t.pop[i].weights.as_ptr()
}

#[no_mangle]
pub extern "C" fn trainer_begin_parallel_gen() {
    let t = trainer_mut();
    t.eval_idx = 0;
    t.status.eval_index = 0.0;
}

#[no_mangle]
pub extern "C" fn trainer_submit_eval(
    idx: u32,
    fitness: f32,
    armor_kills: f32,
    heli_damage: f32,
    survival: f32,
    resupplies: f32,
    score_lead: f32,
    won: f32,
    c0: f32,
    c1: f32,
    c2: f32,
    c3: f32,
    c4: f32,
    c5: f32,
    c6: f32,
) -> u32 {
    trainer_mut().submit_eval(
        idx as usize,
        EvalMetrics {
            fitness,
            armor_kills,
            heli_damage,
            survival,
            resupplies,
            score_lead,
            won: won > 0.5,
            comp: [c0, c1, c2, c3, c4, c5, c6],
        },
    )
}

#[no_mangle]
pub extern "C" fn trainer_apply_exam_run(
    run_idx: u32,
    total_runs: u32,
    fitness: f32,
    armor_kills: f32,
    heli_damage: f32,
    survival: f32,
    resupplies: f32,
    score_lead: f32,
    won: f32,
) {
    let t = trainer_mut();
    let r = (run_idx as usize).min(9);
    let base = r * 4;
    t.exam_details[base] = if won > 0.5 { 1.0 } else { 0.0 };
    t.exam_details[base + 1] = fitness;
    t.exam_details[base + 2] = armor_kills;
    t.exam_details[base + 3] = survival;
    let _ = (heli_damage, resupplies);
    let n = (total_runs as usize).clamp(1, 10);
    if r + 1 == n {
        // Recompute aggregate from exam_details
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut kill_sum = 0.0_f32;
        let mut surv_sum = 0.0_f32;
        for k in 0..n {
            wins += t.exam_details[k * 4];
            fit_sum += t.exam_details[k * 4 + 1];
            kill_sum += t.exam_details[k * 4 + 2];
            surv_sum += t.exam_details[k * 4 + 3];
        }
        let nf = n as f32;
        t.status.exam_win_rate = wins / nf;
        t.status.exam_avg_fitness = fit_sum / nf;
        t.status.exam_avg_kills = kill_sum / nf;
        t.status.exam_avg_survival = surv_sum / nf;
        t.status.exam_score_lead = score_lead;
        t.status.exam_runs = nf;
    }
}

#[no_mangle]
pub extern "C" fn cmd_trainer_gen_seed_lo() -> u32 {
    cmd_trainer_mut().gen_seed as u32
}

#[no_mangle]
pub extern "C" fn cmd_trainer_gen_seed_hi() -> u32 {
    (cmd_trainer_mut().gen_seed >> 32) as u32
}

#[no_mangle]
pub extern "C" fn cmd_trainer_pop_weights_ptr(idx: u32) -> *const f32 {
    let t = cmd_trainer_mut();
    let i = (idx as usize).min(crate::commander::CMD_MAX_POP - 1);
    t.pop[i].weights.as_ptr()
}

#[no_mangle]
pub extern "C" fn cmd_trainer_begin_parallel_gen() {
    let t = cmd_trainer_mut();
    t.eval_idx = 0;
    t.status.eval_index = 0.0;
}

#[no_mangle]
pub extern "C" fn cmd_trainer_submit_eval(
    idx: u32,
    fitness: f32,
    zones_held: f32,
    score_lead: f32,
    force_ratio: f32,
    refunds: f32,
    won: f32,
    c0: f32,
    c1: f32,
    c2: f32,
    c3: f32,
    c4: f32,
    c5: f32,
    c6: f32,
) -> u32 {
    cmd_trainer_mut().submit_eval(
        idx as usize,
        CmdEvalMetrics {
            fitness,
            zones_held,
            score_lead,
            force_ratio,
            refunds,
            won: won > 0.5,
            comp: [c0, c1, c2, c3, c4, c5, c6],
        },
    )
}

#[no_mangle]
pub extern "C" fn cmd_trainer_apply_exam_run(
    run_idx: u32,
    total_runs: u32,
    fitness: f32,
    zones_held: f32,
    score_lead: f32,
    force_ratio: f32,
    won: f32,
) {
    let t = cmd_trainer_mut();
    let r = (run_idx as usize).min(9);
    let base = r * 4;
    t.exam_details[base] = if won > 0.5 { 1.0 } else { 0.0 };
    t.exam_details[base + 1] = fitness;
    t.exam_details[base + 2] = zones_held;
    t.exam_details[base + 3] = score_lead;
    let n = (total_runs as usize).clamp(1, 10);
    if r == 0 {
        t.status.exam_avg_force_ratio = 0.0;
    }
    t.status.exam_avg_force_ratio += force_ratio / (n as f32);
    if r + 1 == n {
        let mut wins = 0.0_f32;
        let mut fit_sum = 0.0_f32;
        let mut zone_sum = 0.0_f32;
        let mut lead_sum = 0.0_f32;
        for k in 0..n {
            wins += t.exam_details[k * 4];
            fit_sum += t.exam_details[k * 4 + 1];
            zone_sum += t.exam_details[k * 4 + 2];
            lead_sum += t.exam_details[k * 4 + 3];
        }
        let nf = n as f32;
        t.status.exam_win_rate = wins / nf;
        t.status.exam_avg_fitness = fit_sum / nf;
        t.status.exam_avg_zones = zone_sum / nf;
        t.status.exam_score_lead = lead_sum / nf;
        t.status.exam_runs = nf;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrecks_outlive_slots_and_fall_to_ground() {
        let mut w = World::new(77);
        w.fog_enabled=false;
        for k in 0..8 {
            let kind=UnitKind::from_u8(k).unwrap();
            let u=w.spawn_unit(kind,0,0.,0.).unwrap();
            w.damage_unit(u,1,UnitKind::AntiAir as u8,1e6,1.,1.,0.,1.,false,false);
            assert!(!w.units.alive[u]);
        }
        w.pack_render_buffers();
        assert_eq!(w.visible_wrecks.len(),8);
        assert!(w.visible_wrecks[1].hp_ratio<0.);
        assert_eq!(w.visible_wrecks[0].hp_ratio,0.);
        assert!(w.visible_wrecks[1].y>w.visible_wrecks[1].ground_y);
        w.match_time=15.;
        w.pack_render_buffers();
        for wreck in &w.visible_wrecks {
            assert!(wreck.hp_ratio>0.);
            assert!((wreck.y-wreck.ground_y).abs()<0.001);
            assert_eq!(wreck.scale,1.);
        }
        w.reset_in_place(1);
        assert!(w.wrecks.is_empty());
    }

    #[test]
    fn follow_tracks_without_cycles_or_slot_reuse() {
        let mut w=World::new(15);
        w.units.alive.fill(false);
        let a=w.spawn_unit(UnitKind::TransportHeli,0,0.,0.).unwrap();
        let b=w.spawn_unit(UnitKind::Infantry,0,90.,0.).unwrap();
        w.units.selected[a]=true;
        assert_eq!(w.follow_selected(b),1);
        w.units.selected[a]=false;
        w.units.selected[b]=true;
        assert_eq!(w.follow_selected(a),0);
        w.units.selected[b]=false;
        w.units.x[b]+=11.;
        w.step();
        assert_eq!(w.units.order_x[a],w.units.x[b]);
        assert!(!w.route_lines.is_empty());
        w.units.alive[b]=false;
        assert_eq!(w.spawn_unit(UnitKind::Infantry,0,30.,0.),Some(b));
        w.step();
        assert_eq!(w.units.order[a],OrderKind::Idle);
        assert!(w.route_lines.is_empty());
    }

    #[test]
    fn forest_seed_and_cover_for_every_kind() {
        let mut w=World::new(33);
        let original=w.forests;
        w.reset_in_place(597);
        assert_ne!(original,w.forests);
        w.reset_in_place(33);
        assert_eq!(original,w.forests);
        for [x,z,r] in original {
            assert!(w.obstacles[w.base_obstacles..w.obstacle_len].iter().any(|o| (o.x-x).hypot(o.z-z)<r));
        }
        let [cx,cz,_]=original[0];
        for k in 0..7 {
            let u=w.spawn_unit(UnitKind::from_u8(k).unwrap(),0,0.,0.).unwrap();
            let mut loss=|x,z|{
                w.units.x[u]=x;
                w.units.z[u]=z;
                let hp=w.units.hp[u];
                w.damage_unit(u,1,UnitKind::AntiAir as u8,10.,1.,1.,1.,0.,false,true);
                hp-w.units.hp[u]
            };
            let open=loss(0.,0.);
            assert!((loss(cx,cz)*2.-open).abs()<0.001);
        }
    }

    #[test]
    fn test_all_eight_unit_types_spawn_and_pack() {
        let mut w = World::new(42);
        w.fog_enabled = false;
        w.pack_render_buffers();
        // Each faction starts with 3 tanks, 2 attack helis, 1 air transport, 1 Stryker, 3 infantry, 2 support, 1 AA, 1 artillery = 14 per side = 28 total
        assert_eq!(w.count_faction_units(FACTION_BLUE), 14);
        assert_eq!(w.count_faction_units(FACTION_RED), 14);
        assert_eq!(w.hud.render_unit_total as usize, 22); // Six passengers are in the roster only.
        assert_eq!(w.hud.kind_counts[UnitKind::Tank as usize] as usize, 6);
        assert_eq!(w.hud.kind_counts[UnitKind::AttackHeli as usize] as usize, 4);
        assert_eq!(w.hud.kind_counts[UnitKind::TransportHeli as usize] as usize, 2);
        assert_eq!(w.hud.kind_counts[UnitKind::Infantry as usize] as usize, 0);
        assert_eq!(w.hud.kind_counts[UnitKind::Stryker as usize] as usize, 2);
        assert_eq!(w.hud.kind_counts[UnitKind::SupportVehicle as usize] as usize, 4);
        assert_eq!(w.hud.kind_counts[UnitKind::AntiAir as usize] as usize, 2);
        assert_eq!(w.hud.kind_counts[UnitKind::Artillery as usize] as usize, 2);
    }

    #[test]
    fn non_tank_units_accelerate_from_rest_and_respect_speed_caps() {
        let mut w = World::new(302);
        // Measure straight-line acceleration separately from the tracked pivot test.
        w.terrain=crate::navigation::Terrain::new(&[]);
        for (kind, rate) in [
            (UnitKind::AttackHeli, 3.6),
            (UnitKind::TransportHeli, 3.0),
            (UnitKind::Infantry, 1.2),
            (UnitKind::SupportVehicle, 1.0),
            (UnitKind::AntiAir, 1.25),
            (UnitKind::Artillery, 0.85),
        ] {
            w.units.alive.fill(false);
            w.ai_timer = [99.0, 99.0];
            let i = w.spawn_unit(kind, FACTION_BLUE, -420.0, 100.0).unwrap();
            w.units.order[i] = OrderKind::Move;
            w.units.order_x[i] = 420.0;
            w.units.order_z[i] = 100.0;
            let top = if kind.is_air() { kind.stats().speed } else { kind.stats().speed / 3.0 };
            let ticks = ((top / rate + 1.5) / DT).ceil() as usize;
            let mut prev = 0.0;
            for tick in 1..=ticks {
                w.step();
                let speed = w.units.speed_kmh[i] / 3.6;
                assert!(speed <= top + 0.001);
                assert!(speed - prev <= rate * DT + 0.0001);
                if tick == 6 {
                    assert!((speed - rate * 0.1).abs() < 0.001,"kind {} at 100 ms: {speed}",kind as u8);
                }
                prev = speed;
            }
            assert!((prev - top).abs() < 0.01, "kind {} reached {prev} of {top}", kind as u8);
        }
    }

    #[test]
    fn infantry_walks_at_four_kmh_and_turns() {
        let mut w = World::new(42);
        w.units.alive.fill(false);
        let i = w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, 0.0, 0.0).unwrap();
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = 100.0;
        w.units.order_z[i] = 22.0;
        w.units.vx[i] = 3.0; // Exercise the cap even with excess initial velocity.
        for _ in 0..600 {
            w.step();
            assert!(w.units.speed_kmh[i] <= 4.0001);
        }
        assert!((w.units.z[i].hypot(w.units.x[i]) - 40.0 / 3.6).abs() < 0.02);
        assert!(w.units.yaw[i].sin() > 0.19);
        assert!(w.units.stride[i] > 0.0);
    }

    #[test]
    fn service_requires_both_units_to_stop() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let truck=w.spawn_unit(UnitKind::SupportVehicle,0,0.,0.).unwrap();
        let unit=w.spawn_unit(UnitKind::Infantry,0,13.,0.).unwrap();
        w.units.ammo[unit]=1.;
        w.units.hp[unit]=50.;
        let supplies=|w:&World| (w.units.hp[unit],w.units.ammo[unit],w.units.ammo[truck]);
        for mover in [truck,unit] {
            let before=supplies(&w);
            w.units.order[mover]=OrderKind::Move;
            w.units.order_x[mover]=if mover==truck {-60.} else {60.};
            w.units.order_z[mover]=0.;
            w.step();
            assert!(w.units.speed_kmh[mover]>0.);
            assert_eq!(before,supplies(&w));
            assert_eq!(w.units.repair_fx[unit]+w.units.resupply_fx[unit],0.);
            w.units.order[mover]=OrderKind::Idle;
            for _ in 0..60 {
                w.step();
                if w.units.speed_kmh[mover]==0. { break; }
                assert_eq!(before,supplies(&w));
            }
            let after=supplies(&w);
            assert!(after.0>before.0 && after.1>before.1 && after.2<before.2);
        }
    }

    #[test]
    fn truck_finishes_one_customer_before_switching() {
        let mut w=World::new(47);
        w.units.alive.fill(false);
        let truck=w.spawn_unit(UnitKind::SupportVehicle,0,0.,0.).unwrap();
        let a=w.spawn_unit(UnitKind::Tank,0,12.,0.).unwrap();
        let b=w.spawn_unit(UnitKind::Tank,0,-14.,0.).unwrap();
        for u in [truck,a,b] { w.units.z[u]=0.; }
        w.units.x[truck]=0.;
        w.units.x[a]=13.;
        w.units.x[b]=-14.;
        w.units.ammo[a]=1.;
        w.units.ammo[b]=1.;
        w.step();
        assert!(w.units.ammo[a]>1.);
        assert_eq!(w.units.ammo[b],1.);
        w.units.x[b]=-12.6;
        w.step();
        assert_eq!(w.units.ammo[b],1.);
        w.units.ammo[a]=UnitKind::Tank.stats().max_ammo;
        w.step();
        assert!(w.units.ammo[b]>1.);
        let old=w.units.ammo[b];
        w.units.x[b]=w.units.x[truck]-17.;
        w.step();
        assert_eq!(w.units.ammo[b],old);
    }

    #[test]
    fn test_support_vehicle_repairs_and_resupplies() {
        let mut w = World::new(7);
        // Clear starting units for clean isolated test
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        let tank = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, 0.0, 0.0).unwrap();
        let _sup = w.spawn_unit(UnitKind::SupportVehicle, FACTION_BLUE, 14.0, 0.0).unwrap();

        w.units.hp[tank] = 100.0;
        w.units.ammo[tank] = 1.0;

        for _ in 0..180 {
            w.step();
        }
        assert!(w.units.hp[tank] > 114.0 && w.units.hp[tank] < 120.0, "Support vehicle must repair HP at 5.6 HP/sec");
        assert!((w.units.ammo[tank]-3.16).abs()<0.01, "Three seconds at 0.72 units/s");
    }

    #[test]
    fn infantry_boarding_requests_descent_in_either_slot_order() {
        for first in [false,true] {
            let mut w = World::new(9);
            w.units.alive.fill(false);
            let mut kinds = [UnitKind::Infantry, UnitKind::TransportHeli];
            if first { kinds.reverse(); }
            let mut ids = kinds.map(|kind| w.spawn_unit(kind,0,0.,0.).unwrap());
            if first { ids.reverse(); }
            let [inf,trans] = ids;
            w.units.order[inf] = OrderKind::BoardTransport;
            w.units.target_id[inf] = trans as i16;
            for _ in 0..240 { w.step_headless(); }
            assert_eq!(w.units.embarked_in[inf],trans as i16);
        }
    }

    #[test]
    fn transport_vertical_speed_and_continuous_unloading() {
        let mut w = World::new(9);
        w.units.alive.fill(false);
        let t = w.spawn_unit(UnitKind::TransportHeli, 0, 0., 0.).unwrap();
        let passenger = w.spawn_unit(UnitKind::Infantry, 0, 0., 0.).unwrap();
        assert!(w.embark_unit(passenger, t));
        let start = w.units.y[t];
        sim_setting(2,17,4.);
        sim_setting(2,18,1.5);
        w.units.order[t] = OrderKind::UnloadAt;
        w.units.order_x[t] = w.units.x[t];
        w.units.order_z[t] = w.units.z[t];
        for _ in 0..60 { w.step(); }
        assert!((start - w.units.y[t] - 4.).abs() < 0.001);
        w.units.y[t] = terrain_height(w.units.x[t], w.units.z[t]) + 5.2;
        for _ in 0..45 { w.step(); }
        w.units.order[t] = OrderKind::Idle;
        w.step();
        w.units.order[t] = OrderKind::UnloadAt;
        for _ in 0..89 { w.step(); }
        assert_eq!(w.units.cargo_count[t], 1);
        w.step();
        assert_eq!(w.units.cargo_count[t], 0);
        let low = w.units.y[t];
        for _ in 0..60 { w.step(); }
        assert!((w.units.y[t] - low - 4.).abs() < 0.001);
    }

    #[test]
    fn test_transport_helicopter_airlift_embark_and_disembark() {
        let mut w = World::new(9);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        let trans = w.spawn_unit(UnitKind::TransportHeli, FACTION_BLUE, -120.0, 0.0).unwrap();
        let inf = w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, -118.0, 0.0).unwrap();

        assert!(w.embark_unit(inf, trans));
        assert_eq!(w.units.cargo_count[trans], 1);
        assert_eq!(w.units.embarked_in[inf], trans as i16);

        w.units.order[trans] = OrderKind::UnloadAt;
        w.units.order_x[trans] = 0.0;
        w.units.order_z[trans] = 0.0;

        // Allow for flight, descent and the configured unloading interval.
        for _ in 0..1080 {
            w.step();
        }
        assert_eq!(w.units.cargo_count[trans], 0, "Transport should have unloaded cargo");
        assert_eq!(w.units.embarked_in[inf], -1, "Infantry should be disembarked");
        let dist_to_center = (w.units.x[inf].powi(2) + w.units.z[inf].powi(2)).sqrt();
        assert!(dist_to_center < 35.0, "Infantry should be dropped near zone center");
    }

    #[test]
    fn test_three_zones_conquered_instant_victory() {
        let mut w = World::new(11);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        // Place Blue infantry inside all 3 zones
        for z in 0..NUM_ZONES {
            let zx = w.zones[z].x;
            let zz = w.zones[z].z;
            w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, zx, zz);
            w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, zx + 2.0, zz);
        }
        for _ in 0..600 {
            w.step();
            if w.winner >= 0 {
                break;
            }
        }
        assert_eq!(w.winner, FACTION_BLUE as i8);
        assert_eq!(w.win_reason, 1, "All 3 zones conquered triggers domination victory");
    }

    #[test]
    fn test_zone_points_rate_and_1000_point_victory() {
        let mut w = World::new(13);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        // Blue owns 2 zones -> +2 pts/sec
        w.zones[0].owner = FACTION_BLUE as i8;
        w.zones[0].progress = 1.0;
        w.zones[1].owner = FACTION_BLUE as i8;
        w.zones[1].progress = 1.0;
        w.score[0] = 998.0;

        // 1.5 seconds (90 ticks) at +2 pts/sec should push Blue to 1000 points victory
        for _ in 0..90 {
            w.step();
        }
        assert_eq!(w.score_rate[0], 2.0);
        assert_eq!(w.winner, FACTION_BLUE as i8);
        assert_eq!(w.win_reason, 2, "Reaching 1000 points triggers points victory");
    }

    #[test]
    fn test_combat_and_ammo_consumption() {
        let mut w = World::new(19);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        let blue_tank = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, -60.0, 0.0).unwrap();
        let red_tank = w.spawn_unit(UnitKind::Tank, FACTION_RED, 60.0, 0.0).unwrap();

        let init_ammo = w.units.ammo[blue_tank];
        let init_hp = w.units.hp[red_tank];
        for _ in 0..180 {
            w.step();
        }
        assert!(w.units.ammo[blue_tank] < init_ammo, "Firing consumes ammo");
        assert!(w.units.hp[red_tank] < init_hp, "Enemy tank takes damage");
    }

    #[test]
    fn test_attack_heli_nn_trainer_evolves_and_runs_exam() {
        let mut trainer = HeliTrainer::new(12345);
        trainer.cfg.pop_size = 8;
        trainer.cfg.eval_ticks = 360;
        // Run 2 full generations
        for _ in 0..16 {
            trainer.step_batch(1);
        }
        assert_eq!(trainer.status.generation as u32, 2);
        assert_eq!(trainer.status.history_len as u32, 2);
        assert!(trainer.status.all_time_best.is_finite());

        // Run Armata-style unseen-seed Exam
        trainer.run_exam(2);
        assert_eq!(trainer.status.exam_runs as u32, 2);
        assert!(trainer.status.exam_avg_fitness.is_finite());
    }

    #[test]
    fn test_mobile_aa_counters_helicopter_and_artillery_fires_long_range() {
        let mut w = World::new(77);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        w.requisition = [0.0, 0.0];
        // Mobile AA vs enemy Attack Helicopter at 220m
        let aa = w.spawn_unit(UnitKind::AntiAir, FACTION_BLUE, -100.0, 0.0).unwrap();
        let heli = w.spawn_unit(UnitKind::AttackHeli, FACTION_RED, 120.0, 0.0).unwrap();
        let init_hp = w.units.hp[heli];
        // Allow the aircraft time to approach from rest.
        for _ in 0..540 {
            w.step();
        }
        assert!(
            !w.units.alive[heli] || w.units.hp[heli] < init_hp,
            "Mobile AA must damage/destroy enemy helicopter (alive={}, hp={}, aa_ammo={}, aa=({:.0},{:.0}), heli=({:.0},{:.0},{:.0}))",
            w.units.alive[heli],
            w.units.hp[heli],
            w.units.ammo[aa],
            w.units.x[aa],
            w.units.z[aa],
            w.units.x[heli],
            w.units.y[heli],
            w.units.z[heli]
        );
        assert!(w.units.ammo[aa] < UnitKind::AntiAir.stats().max_ammo);

        // Both endpoints must be dry. Use the central plateau for the target
        // and observer so terrain cannot invalidate this visibility fixture.
        let mut w = World::new(77);
        w.units.alive.fill(false);
        w.requisition = [0.0, 0.0];
        w.ai_timer = [99.,99.];
        let arty = w.spawn_unit(UnitKind::Artillery, FACTION_BLUE, -280.0, -12.0).unwrap();
        let _spotter = w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, -50.0, -12.0).unwrap();
        let tank = w.spawn_unit(UnitKind::Tank, FACTION_RED, 40.0, -12.0).unwrap();
        // Keep the observer alive throughout the five-second setup.
        w.units.cooldown[tank] = 99.;
        w.units.extra_cd[tank] = [99.; 2];
        assert_eq!(w.units.x[tank] - w.units.x[arty], 320.);
        w.update_fog_of_war(true);
        assert!(w.spotted_by[0][tank]);
        let tank_hp0 = w.units.hp[tank];
        let full = w.units.ammo[arty];
        for _ in 0..299 { w.step(); }
        assert_eq!(w.units.ammo[arty], full);
        w.step();
        assert_eq!(w.units.ammo[arty], full - 1.);
        let pos = (w.units.x[arty], w.units.z[arty]);
        w.units.order[arty] = OrderKind::Move;
        w.units.order_x[arty] = pos.0 + 50.;
        w.units.order_z[arty] = pos.1;
        w.units.cooldown[arty] = 0.;
        for _ in 0..300 {
            w.step();
            assert_eq!((w.units.x[arty],w.units.z[arty]),pos);
        }
        assert_eq!(w.units.ammo[arty],full - 1.);
        w.step();
        assert_ne!((w.units.x[arty],w.units.z[arty]),pos);
        assert_eq!(w.units.stationary_ticks[arty],0);
        for _ in 0..60 {
            w.step();
        }
        assert!(w.units.ammo[arty] < UnitKind::Artillery.stats().max_ammo, "Artillery must fire at spotted 320m target");
        assert!(
            !w.units.alive[tank] || w.units.hp[tank] < tank_hp0,
            "High-arc 155mm artillery shell must hit distant spotted target"
        );
    }

    #[test]
    fn test_fog_of_war_blocks_blind_autofire_and_hides_unspotted_enemies() {
        let mut w = World::new(88);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        w.requisition = [0.0, 0.0];
        // Blue Artillery at (-240, 0) (clear road corridor) has 430m range but only 165m vision.
        // Red Tank at (40, 0) is 280m away -> INSIDE weapon range, OUTSIDE vision!
        let arty = w.spawn_unit(UnitKind::Artillery, FACTION_BLUE, -240.0, 0.0).unwrap();
        let red_tank = w.spawn_unit(UnitKind::Tank, FACTION_RED, 40.0, 0.0).unwrap();
        w.ai_timer = [99.0, 99.0];
        w.update_fog_of_war(true);
        w.pack_render_buffers();

        assert!(!w.spotted_by[FACTION_BLUE as usize][red_tank], "Red tank 280m away must be hidden in fog");
        assert_eq!(w.hud.render_unit_total as usize, 1, "Unspotted enemy must not be packed into player render buffer");

        for _ in 0..120 {
            w.step();
        }
        assert_eq!(
            w.units.ammo[arty],
            UnitKind::Artillery.stats().max_ammo,
            "Artillery must NOT auto-fire at an unseen enemy in Fog of War"
        );

        // Use the open highway corridor. The old scout position is now a city lot.
        let _scout = w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, -20.0, 0.0).unwrap();
        for _ in 0..190 {
            w.step();
        }
        assert!(w.spotted_by[FACTION_BLUE as usize][red_tank], "Forward scout must reveal enemy");
        assert!(
            w.units.ammo[arty] < UnitKind::Artillery.stats().max_ammo,
            "Artillery must automatically open fire once enemy is spotted!"
        );
    }

    #[test]
    fn test_units_hold_fire_when_object_or_unit_blocks_trajectory() {
        let mut w = World::new(99);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        w.requisition = [0.0, 0.0];
        w.ai_timer = [99.0, 99.0];
        // Place Blue Tank and Red Tank on the flat Bravo plateau with clear sight (80m apart)
        let blue_tank = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, -40.0, 0.0).unwrap();
        let red_tank = w.spawn_unit(UnitKind::Tank, FACTION_RED, 40.0, 0.0).unwrap();
        w.update_fog_of_war(true);
        assert!(w.has_clear_trajectory(blue_tank, red_tank), "Clear plateau line must allow firing");

        // Place a friendly Support Vehicle directly in between them at (0, 0)!
        let blocker = w.spawn_unit(UnitKind::SupportVehicle, FACTION_BLUE, 0.0, 0.0).unwrap();
        assert!(!w.has_clear_trajectory(blue_tank, red_tank), "Friendly vehicle in between must block trajectory");

        let init_ammo = w.units.ammo[blue_tank];
        for _ in 0..120 {
            w.step();
        }
        assert_eq!(w.units.ammo[blue_tank], init_ammo, "Tank must NOT fire through blocking vehicle");

        // Move blocking vehicle out of the way -> Tank opens fire immediately!
        w.units.z[blocker] = 45.0;
        for _ in 0..90 {
            w.step();
        }
        assert!(w.units.ammo[blue_tank] < init_ammo, "Tank must fire once trajectory is clear");
    }

    #[test]
    fn test_support_vehicle_finite_supply_withdraws_and_reimburses() {
        let mut w = World::new(101);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        w.requisition = [200.0, 200.0];
        w.ai_timer = [99.0, 99.0];

        // 1. Confirm Support Vehicle does NOT regenerate supply even right at HQ depot
        let sup = w.spawn_unit(UnitKind::SupportVehicle, FACTION_BLUE, -380.0, 15.0).unwrap();
        w.units.ammo[sup] = 10.0;
        for _ in 0..60 {
            w.step();
        }
        assert_eq!(w.units.ammo[sup], 10.0, "Support vehicle must have finite supply with no HQ regeneration");

        // 2. Drain its remaining 10 supply into an empty tank (12 shells need ~12.6 supply)
        let tank = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, -305.0, 15.0).unwrap();
        w.units.x[sup] = -319.0;
        w.units.ammo[tank] = 0.0;

        for _ in 0..1000 {
            w.step();
            if w.units.order[sup] == OrderKind::LeaveBattle {
                break;
            }
        }
        assert_eq!(w.units.ammo[sup], 0.0, "Support vehicle supply must drain completely to 0");
        assert_eq!(
            w.units.order[sup],
            OrderKind::LeaveBattle,
            "Depleted support vehicle must automatically begin leaving the battle"
        );
        assert!(w.units.ammo[tank] > 8.0, "Tank should have received the remaining supply");

        // 3. Record CP right before exit (top to 600 so passive income is paused and refund is exact!)
        w.requisition[0] = 600.0;
        // The truck now starts its return at 1 m/s².
        for _ in 0..3300 {
            w.step();
            if !w.units.alive[sup] {
                break;
            }
        }
        assert!(!w.units.alive[sup], "Empty support vehicle must exit the battlefield");
        assert_eq!(w.support_refund_count, 1, "Blue support refund counter must increment");
        let refund=UnitKind::SupportVehicle.stats().cost/3.;
        assert_eq!(w.support_refund_last,refund);
        assert!((w.requisition[0]-600.-refund).abs()<0.001);
    }

    #[test]
    fn test_commander_nn_fog_gated_command_and_evolution() {
        // 1. Verify exact Armata tiny-net parameter count: 21*12 + 12 + 12*12 + 12 = 420 weights
        assert_eq!(CommanderBrain::weight_count(8), 284);
        assert_eq!(CommanderBrain::weight_count(12), 420);
        assert_eq!(CommanderBrain::weight_count(16), 556);

        // 2. Verify live Fog-gated Commander executes strategic cycle & issues orders to Vanguard
        let mut w = World::new(202);
        w.cmd_nn_enabled = true;
        w.cmd_brain = CommanderBrain::new_random(12, &mut w.rng);
        for _ in 0..130 {
            w.step();
        }
        assert!(w.cmd_telemetry.enabled > 0.5);
        assert!(w.cmd_telemetry.decision_seq >= 2.0, "Commander must run at 1 Hz");
        let mut moved = 0usize;
        for u in 0..MAX_UNITS {
            if w.units.alive[u]
                && w.units.faction[u] == FACTION_BLUE
                && w.units.order[u] != OrderKind::Idle
            {
                moved += 1;
            }
        }
        assert!(moved >= 8, "Commander Network must dispatch orders across Vanguard units");

        // 3. Verify Commander Evolutionary Trainer evolves 2 generations & completes unseen-seed Exam
        let mut trainer = CommanderTrainer::new(54321);
        trainer.cfg.pop_size = 6;
        trainer.cfg.eval_ticks = 900;
        for _ in 0..12 {
            trainer.step_batch(1);
        }
        assert_eq!(trainer.status.generation as u32, 2);
        assert_eq!(trainer.status.history_len as u32, 2);
        assert!(trainer.status.all_time_best.is_finite());

        trainer.run_exam(2);
        assert_eq!(trainer.status.exam_runs as u32, 2);
        assert!(trainer.status.exam_avg_fitness.is_finite());
    }

    #[test]
    fn test_tank_directional_armor_and_unit_speed_kmh() {
        let mut w = World::new(303);
        for i in 0..MAX_UNITS {
            w.units.alive[i] = false;
        }
        w.ai_timer = [99.0, 99.0];
        let tank = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, 0.0, 0.0).unwrap();
        w.units.yaw[tank] = 0.0; // Facing +X

        // Front hit (+X incoming): 0.45x -> 45 dmg
        let hp0 = w.units.hp[tank];
        w.damage_unit(tank, FACTION_RED, UnitKind::Tank as u8, 100.0, 1.0, 1.0, 1.0, 0.0, false, true);
        let front_dmg = hp0 - w.units.hp[tank];
        assert!((front_dmg - 45.0).abs() < 0.01, "Front armor must resist 55% (got {})", front_dmg);

        // Side hit (+Z incoming): 1.00x -> 100 dmg
        w.units.hp[tank] = 360.0;
        w.damage_unit(tank, FACTION_RED, UnitKind::Tank as u8, 100.0, 1.0, 1.0, 0.0, 1.0, false, true);
        let side_dmg = 360.0 - w.units.hp[tank];
        assert!((side_dmg - 100.0).abs() < 0.01, "Side armor must take 1.0x (got {})", side_dmg);

        // Rear hit (-X incoming): 1.75x -> 175 dmg
        w.units.hp[tank] = 360.0;
        w.damage_unit(tank, FACTION_RED, UnitKind::Tank as u8, 100.0, 1.0, 1.0, -1.0, 0.0, false, true);
        let rear_dmg = 360.0 - w.units.hp[tank];
        assert!((rear_dmg - 175.0).abs() < 0.01, "Rear armor must take 1.75x (got {})", rear_dmg);

        // Artillery reduction stacks with the usual top damage multiplier.
        w.units.hp[tank] = 360.0;
        w.damage_unit(tank, FACTION_RED, UnitKind::Artillery as u8, 100.0, 1.0, 1.0, 1.0, 0.0, true, true);
        let top_dmg = 360.0 - w.units.hp[tank];
        assert!((top_dmg - 72.5).abs() < 0.01, "Expected half the usual top damage, got {top_dmg}");

        // 432 fixed simulation ticks = 7.2 seconds from rest.
        w.units.order[tank] = OrderKind::Move;
        // Start the straight-line acceleration test aligned with the road.
        w.units.yaw[tank] = 20.0_f32.atan2(95.0);
        w.units.order_x[tank] = 95.0;
        w.units.order_z[tank] = 20.0;
        for tick in 1..=432 {
            w.step();
            let expected = 32.18688 * tick as f32 / 432.0;
            assert!((w.units.speed_kmh[tank] - expected).abs() < 0.002);
        }
    }

    #[test]
    fn selection_isolates_vision_without_changing_team_spotting() {
        let mut w = World::new(314);
        w.units.alive.fill(false);
        let i = w.spawn_unit(UnitKind::SupportVehicle, FACTION_BLUE, 0., 0.).unwrap();
        let j = w.spawn_unit(UnitKind::TransportHeli, FACTION_BLUE, 340., 0.).unwrap();
        w.spawn_unit(UnitKind::AttackHeli, FACTION_RED, 350., 0.).unwrap();
        w.spawn_unit(UnitKind::AttackHeli, FACTION_RED, 25., 0.).unwrap();
        w.update_fog_of_war(true);
        let shared = w.spotted_by;
        w.units.selected[i] = true;
        w.pack_render_buffers();
        assert_eq!(w.hud.render_unit_total, 2.);
        assert!(w.is_pos_visible_to_blue(0., 0.));
        assert!(!w.is_pos_visible_to_blue(340., 0.));
        assert_eq!(w.spotted_by, shared);
        assert_eq!(w.hud.selected_max_speed_kmh, 45.);
        assert!((speed_limit(UnitKind::SupportVehicle, 0., 70.) * 3.6 - 15.).abs() < 0.001);
        w.units.selected[j] = true;
        w.pack_render_buffers();
        assert_eq!(w.hud.render_unit_total, 4.);
        assert_eq!(w.display_fog, w.fog_blue_smooth);
        w.units.selected[i] = false;
        w.pack_render_buffers();
        assert!(!w.is_pos_visible_to_blue(0., 0.));
        assert!(w.is_pos_visible_to_blue(340., 0.));
        w.units.selected[j] = false;
        w.pack_render_buffers();
        assert_eq!(w.hud.render_unit_total, 4.);
    }

    #[test]
    fn road_speed_and_off_road_penalty() {
        for id in 0..NUM_UNIT_KINDS {
            let k = UnitKind::from_u8(id as u8).unwrap();
            let road = speed_limit(k, 0.0, 0.0);
            assert_eq!(road, k.stats().speed);
            for (x,z) in [(0.,20.),(-52.,18.),(52.,-18.),(25.,40.),(-25.,-40.)] {
                assert_eq!(speed_limit(k,x,z),road);
            }
            assert_eq!(speed_limit(k, 0.0, 70.0), if k.is_air() { road } else { road/3.0 });
        }
    }

    #[test]
    fn bravo_streets_and_highway_are_navigable() {
        let w=World::new(42);
        let radius=UnitKind::SupportVehicle.stats().radius;
        for x in [-52.,0.,52.] {
            for z in -40..=40 {
                assert!(w.terrain.free((x,z as f32),radius));
            }
        }
        for x in -56..=56 {
            let x=x as f32;
            for z in [-40.,40.,road_center(x)] {
                assert!(w.terrain.free((x,z),radius), "blocked at {x}, {z}");
            }
        }
    }

    #[test]
    fn infantry_enters_takes_one_fifth_damage_and_leaves() {
        let mut w = World::new(21);
        w.units.alive.fill(false);
        w.ai_timer = [99.0,99.0];
        let i = w.spawn_unit(UnitKind::Infantry, FACTION_BLUE, -147., -54.).unwrap();
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = -125.;
        w.units.order_z[i] = -55.;
        for _ in 0..1800 { w.step_headless(); }
        assert!(w.entrances[i].is_some());
        let hp = w.units.hp[i];
        w.damage_unit(i, FACTION_RED, 0, 50., 1., 1., 0., 0., false, true);
        assert_eq!(w.units.hp[i], hp - 10.);
        w.units.order_x[i] = -180.;
        w.units.order[i] = OrderKind::Move;
        w.step_headless();
        assert!(w.entrances[i].is_none());
        assert!(w.terrain.free((w.units.x[i], w.units.z[i]), UnitKind::Infantry.stats().radius));
        w.damage_unit(i, FACTION_RED, 0, 50., 1., 1., 0., 0., false, true);
        assert_eq!(w.units.hp[i], hp - 60.);
    }

    #[test]
    fn ground_units_cross_former_riverbed() {
        let mut w = World::new(18);
        w.units.alive.fill(false);
        w.ai_timer = [200.,200.];
        for x in (-500..=500).step_by(5) {
            for z in (-500..=500).step_by(5) {
                assert!(math::terrain_height(x as f32,z as f32) >= 1.0);
            }
        }
        let i = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, 0., 150.).unwrap();
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = 110.;
        w.units.order_z[i] = 150.;
        for _ in 0..4200 {
            w.step_headless();
            assert!(math::terrain_height(w.units.x[i], w.units.z[i]) >= 0.05);
        }
        assert!(w.units.x[i] > 95., "stuck at {} {}",w.units.x[i],w.units.z[i]);
    }

    #[test]
    fn ground_route_detours_around_a_house() {
        let mut w = World::new(21);
        w.units.alive.fill(false);
        w.ai_timer = [99.0,99.0];
        let i = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, -150., -55.).unwrap();
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = -99.;
        w.units.order_z[i] = -55.;
        for _ in 0..1500 {
            w.step_headless();
            let p = (w.units.x[i], w.units.z[i]);
            assert!(w.terrain.free(p, UnitKind::Tank.stats().radius));
            assert!((p.0+125.).hypot(p.1+55.) > 11.);
        }
        assert!(w.units.x[i] > -110., "stuck at {} {}", w.units.x[i], w.units.z[i]);
    }

    #[test]
    fn tank_pivots_in_place_and_recenters_independently() {
        let mut w = World::new(45);
        w.units.alive.fill(false);
        w.ai_timer = [99., 99.];
        let i = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, 0., 0.).unwrap();
        w.units.turret_yaw[i] = core::f32::consts::PI;
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = -50.;
        for tick in 1..=327 {
            w.step_headless();
            let seconds = tick as f32 * DT;
            assert!((w.units.yaw[i].abs().to_degrees() - 33. * seconds).abs() < 0.01);
            let remaining = (180. - 40. * seconds).max(0.);
            assert!((w.units.turret_yaw[i].abs().to_degrees() - remaining).abs() < 0.01);
            assert_eq!((w.units.x[i], w.units.z[i]), (0., 0.));
        }
        w.step_headless();
        assert!(w.units.x[i] < 0.);
    }

    #[test]
    fn tank_speed_tracks_pavement_and_cross_country_limits() {
        let mut w = World::new(304);
        w.units.alive.fill(false);
        w.ai_timer = [99.0, 99.0];
        // This chord remains inside the winding road through the map centre.
        let i = w.spawn_unit(UnitKind::Tank, FACTION_BLUE, -105.0, -22.0).unwrap();
        w.units.order[i] = OrderKind::Move;
        w.units.order_x[i] = 105.0;
        w.units.order_z[i] = 22.0;
        for _ in 0..1020 {
            w.step();
        }
        assert!((w.units.speed_kmh[i] - 72.42048).abs() < 0.01);
        w.units.z[i] += 16.0;
        // Preserve heading so the speed test doesn't include a steering turn.
        w.units.order_x[i] = w.units.x[i] + 42.0;
        w.units.order_z[i] = w.units.z[i] + 8.8;
        for _ in 0..120 {
            w.step();
            assert!((w.units.speed_kmh[i] - 24.14016).abs() < 0.01);
        }
    }
}

#[cfg(test)]
mod ground_transport_tests {
    use super::*;
    #[test]
    fn stryker_picks_up_and_unloads_on_ground(){
        let mut w=World::new(51);
        w.units.alive.fill(false);
        w.ai_timer=[200.,200.];
        let t=w.spawn_unit(UnitKind::Stryker,0,0.,0.).unwrap();
        let i=w.spawn_unit(UnitKind::Infantry,0,8.,0.).unwrap();
        w.units.order[t]=OrderKind::PickupInfantry;
        w.units.target_id[t]=i as i16;
        w.step_headless();
        assert_eq!(w.units.embarked_in[i],t as i16);
        w.units.order[t]=OrderKind::UnloadAt;
        w.units.order_x[t]=55.;
        w.units.order_z[t]=0.;
        for _ in 0..1200 {
            w.step_headless();
            if w.units.cargo_count[t]==0 {break;}
        }
        assert_eq!(w.units.cargo_count[t],0);
        assert_eq!(w.units.embarked_in[i],-1);
        assert!(w.units.x[t]>32.);
        assert!(!w.units.kind[t].is_air());
    }
}
