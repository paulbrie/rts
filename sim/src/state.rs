use crate::commander::{CmdTelemetry, CommanderBrain};
use crate::fog::FOG_CELLS;
use crate::math::{terrain_height, Rng, MAP_HALF, MAP_SIZE, HQ_X, STAGING_X, OBJECTIVES, MAP_KM};
use crate::nn::{HeliBrain, NnTelemetry};
use crate::obstacles::{generate_map_obstacles, Obstacle};

pub const MAX_UNITS: usize = 256;
pub const MAX_PROJECTILES: usize = 768;
pub const MAX_PARTICLES: usize = 2048;
pub const MAX_BEAMS: usize = 128;
pub const NUM_ZONES: usize = 2*MAP_KM + 1;
const GROUND_STRIDE: usize = MAP_HALF as usize + 1;
pub const NUM_UNIT_KINDS: usize = 8;
pub const MAX_UNITS_PER_FACTION: usize = 40;
pub const MAX_CARGO: usize = 4;
pub const HQ_RETURN_RADIUS: f32 = 65.0;

#[derive(Clone, Copy)]
pub enum InfantryRide {
    Seat(usize),
    Buy(UnitKind),
}

impl InfantryRide {
    pub fn extra_cost(self) -> f32 {
        match self {
            Self::Seat(_) => 0.,
            Self::Buy(kind) => kind.stats().cost,
        }
    }
}
pub const WIN_POINTS: f32 = 1000.0;
pub const DT: f32 = 1.0 / 60.0;
const MPH_TO_MPS: f32 = 0.44704;
const TANK_ROAD_SPEED: f32 = 45.0 * MPH_TO_MPS;

pub fn road_center(x:f32)->f32 { (x * 0.0085).sin() * 28.0 }

// Match the paved strip in TERRAIN_SHADER, ignoring cosmetic edge noise.
pub fn speed_limit(kind: UnitKind, x: f32, z: f32) -> f32 {
    let speed = kind.stats().speed;
    let road_z = road_center(x);
    if kind.is_air() || (x.abs() <= HQ_X-18. && (z - road_z).abs() <= 4.25)
        || crate::obstacles::on_city_street(x,z) {
        speed
    } else {
        speed / offroad_factor().recip()
    }
}

pub const SUPPORT_REIMBURSE_RATIO: f32 = 0.50; // 50% cost (+55 CP) reimbursed when empty Support Vehicle safely exits battle
pub const TANK_ARMOR_FRONT_MULT: f32 = 0.45; // Heavy composite front glacis (55% damage reduction)
pub const TANK_ARMOR_SIDE_MULT: f32 = 1.00;  // Standard side skirts
pub const TANK_ARMOR_REAR_MULT: f32 = 1.75;  // Vulnerable rear engine deck (+75% damage)
pub const TANK_ARMOR_TOP_MULT: f32 = 1.45;   // Thin roof armor vs plunging artillery / top-attack (+45% damage)
pub const TANK_ARTILLERY_MULT: f32 = 0.5;

pub const FACTION_BLUE: u8 = 0; // Vanguard (Player)
pub const FACTION_RED: u8 = 1;  // Crimson (AI)

#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum UnitKind {
    Tank = 0,
    AttackHeli = 1,
    TransportHeli = 2,
    Infantry = 3,
    SupportVehicle = 4,
    AntiAir = 5,
    Artillery = 6,
    Stryker = 7,
}

impl UnitKind {
    pub fn center_height(self) -> f32 {
        match self {
            UnitKind::Infantry => 0.95,
            UnitKind::Tank => 1.3,
            UnitKind::AttackHeli | UnitKind::TransportHeli => 0.5,
            _ => 1.8,
        }
    }


    #[inline]
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Tank),
            1 => Some(Self::AttackHeli),
            2 => Some(Self::TransportHeli),
            3 => Some(Self::Infantry),
            4 => Some(Self::SupportVehicle),
            5 => Some(Self::AntiAir),
            6 => Some(Self::Artillery),
            7 => Some(Self::Stryker),
            _ => None,
        }
    }

    #[inline]
    pub fn is_transport(self) -> bool {
        matches!(self, Self::TransportHeli | Self::Stryker)
    }

    pub fn is_air(self) -> bool {
        matches!(self, Self::AttackHeli | Self::TransportHeli)
    }

    pub fn accepts_damage_from(self, source: u8) -> bool {
        !self.is_air() || source == Self::AntiAir as u8
    }

    /// Realistic 1m = 1 world unit stats tuned for a 1 km x 1 km tactical theater.
    #[inline]
    pub fn stats(self) -> UnitStats {
        SETTINGS.with(|settings| settings.borrow().0[self as usize])
    }

    fn defaults(self) -> UnitStats {
        match self {
            Self::Tank => UnitStats {
                response: 7.5,
                cost: 160.0,
                max_hp: 360.0,
                extra_capacity: [1000.0, 0.0],
                max_ammo: 12.0,
                speed: TANK_ROAD_SPEED,
                acceleration: 20.0 * MPH_TO_MPS / 7.2,
                turn_rate: 33.0_f32.to_radians(),
                radius: 3.95,
                cruise_alt: 0.0,
                ground_range: 190.0,
                air_range: 0.0,
                ground_dmg: 74.0,
                air_dmg: 0.0,
                fire_cd: 2.0,
                splash_radius: 12.0,
                cap_power: 1.0,
                proj_speed: 145.0, // High-velocity visible glowing shell tracer
            },
            Self::AttackHeli => UnitStats {
                response: 3.8,
                cost: 190.0,
                max_hp: 220.0,
                extra_capacity: [120.0, 4.0],
                max_ammo: 16.0,
                speed: 44.0,       // ~160 km/h attack gunship
                acceleration: 3.6,
                turn_rate: 3.1,
                radius: 7.3,
                cruise_alt: 28.0,  // Realistic combat pop-up altitude over hills
                ground_range: 205.0,
                air_range: 0.0,
                ground_dmg: 44.0,
                air_dmg: 0.0,
                fire_cd: 1.05,     // Fires 3-rocket salvo / autocannon burst!
                splash_radius: 9.0,
                cap_power: 0.5,
                proj_speed: 118.0,
            },
            Self::Stryker => UnitStats {
                cost: 95., max_hp: 300., max_ammo: 500., extra_capacity: [0.;2],
                radius: 3.7, speed: 25., acceleration: 1.5, response: 5., turn_rate: 2.,
                cruise_alt: 0., ground_range: 110., air_range: 0., ground_dmg: 10., air_dmg: 0.,
                fire_cd: 0.55, splash_radius: 0., cap_power: 0., proj_speed: 155.,
            },
            Self::TransportHeli => UnitStats {
                response: 3.8,
                cost: 120.0,
                max_hp: 260.0,
                extra_capacity: [0.0, 0.0],
                max_ammo: 24.0,
                speed: 52.0,       // Fast cross-map airlift!
                acceleration: 3.0,
                turn_rate: 2.8,
                radius: 8.18,
                cruise_alt: 32.0,
                ground_range: 110.0,
                air_range: 0.0,
                ground_dmg: 10.0,
                air_dmg: 0.0,
                fire_cd: 0.55,
                splash_radius: 0.0,
                cap_power: 0.0,
                proj_speed: 155.0,
            },
            Self::Infantry => UnitStats {
                response: 7.5,
                cost: 75.0,
                max_hp: 135.0,
                extra_capacity: [0.0, 0.0],
                max_ammo: 20.0,
                speed: 4.0 / 3.6, // Walking speed in m/s
                acceleration: 1.2,
                turn_rate: 6.0,
                radius: 2.55,
                cruise_alt: 0.0,
                ground_range: 125.0,
                air_range: 0.0,
                ground_dmg: 15.0,
                air_dmg: 0.0,
                fire_cd: 0.60,
                splash_radius: 0.0,
                cap_power: 2.2,
                proj_speed: 135.0,
            },
            Self::SupportVehicle => UnitStats {
                response: 7.5,
                cost: 110.0,
                max_hp: 210.0,
                extra_capacity: [0.0, 0.0],
                max_ammo: 100.0,
                speed: 12.5,
                acceleration: 1.0,
                turn_rate: 2.8,
                radius: 5.23,
                cruise_alt: 0.0,
                ground_range: 0.0,
                air_range: 0.0,
                ground_dmg: 0.0,
                air_dmg: 0.0,
                fire_cd: 1.0,
                splash_radius: 0.0,
                cap_power: 0.6,
                proj_speed: 0.0,
            },
            Self::AntiAir => UnitStats {
                response: 7.5,
                cost: 155.0,
                max_hp: 230.0,
                extra_capacity: [0.0, 0.0],
                max_ammo: 24.0,
                speed: 20.0,       // Tracked Gepard / Pantsir SPAAG + SAM
                acceleration: 1.25,
                turn_rate: 2.6,
                radius: 3.8,
                cruise_alt: 0.0,
                ground_range: 115.0, // Light 35mm self-defense vs infantry/light vehicles
                air_range: 295.0,    // Dedicated long-range air defense + C-RAM radar!
                ground_dmg: 14.0,
                air_dmg: 54.0,       // Devastating vs Attack & Transport Helicopters
                fire_cd: 0.95,       // Rapid 35mm flak burst + SAM missile
                splash_radius: 5.0,
                cap_power: 0.8,
                proj_speed: 175.0,
            },
            Self::Artillery => UnitStats {
                response: 7.5,
                cost: 180.0,
                max_hp: 190.0,
                extra_capacity: [0.0, 0.0],
                max_ammo: 8.0,     // Heavy 155mm HE shells — relies on Support Vehicle resupply
                speed: 15.0,       // Self-propelled 155mm Howitzer (M109 / PzH 2000)
                acceleration: 0.85,
                turn_rate: 1.8,
                radius: 3.85,
                cruise_alt: 0.0,
                ground_range: 430.0, // Long-range indirect fire across the 1 km hills!
                air_range: 0.0,
                ground_dmg: 96.0,    // Massive HE splash damage
                air_dmg: 0.0,
                fire_cd: 3.8,
                splash_radius: 24.0,
                cap_power: 0.5,
                proj_speed: 125.0,
            },
        }
    }
}

#[derive(Clone, Copy)]
pub struct UnitStats {
    pub response: f32,
    pub cost: f32,
    pub max_hp: f32,
    pub extra_capacity: [f32; 2],
    pub max_ammo: f32,
    pub speed: f32,
    // Forward speed gain in m/s². Non-tank values are gameplay estimates.
    pub acceleration: f32,
    pub turn_rate: f32,
    // Circular footprint in metres, excluding long overhangs.
    pub radius: f32,
    pub cruise_alt: f32,
    pub ground_range: f32,
    pub air_range: f32,
    pub ground_dmg: f32,
    pub air_dmg: f32,
    pub fire_cd: f32,
    pub splash_radius: f32,
    pub cap_power: f32,
    pub proj_speed: f32,
}

#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum OrderKind {
    Idle = 0,
    Move = 1,
    AttackMove = 2,
    AttackUnit = 3,
    BoardTransport = 4,
    PickupInfantry = 5,
    UnloadAt = 6,
    ResupplyAt = 7,
    LeaveBattle = 8,
    Follow = 9,
}

/// GPU-ready packed unit instance (16 f32 = 64 bytes, 16-byte aligned).
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RenderUnit {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub yaw: f32,

    pub anim_yaw: f32,    // Tank turret yaw (relative) or Heli rotor spin angle
    pub pitch: f32,       // Terrain slope pitch for ground vehicles / forward tilt for helis
    pub hp_ratio: f32,    // 0..1
    pub ammo_ratio: f32,  // 0..1

    pub kind: f32,        // 0..4
    pub faction: f32,     // 0 or 1
    pub flags: f32,       // bit0=selected, bit1=repairing, bit2=resupplying, bit3=low_ammo, bit4=moving
    pub cargo: f32,       // 0..4 for transport heli, or stride phase for infantry

    pub unit_id: f32,
    pub ground_y: f32,
    pub flash: f32,       // hit / muzzle flash timer 0..1
    pub scale: f32,       // recoil (for tank) or visual scale
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RenderProjectile {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub scale: f32,

    pub vx: f32,
    pub vy: f32,
    pub vz: f32,
    pub kind_faction: f32, // kind + faction * 8
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RenderParticle {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub size: f32,

    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub alpha: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RenderBeam {
    pub x0: f32,
    pub y0: f32,
    pub z0: f32,
    pub kind: f32, // 0 = repair (green), 1 = ammo (gold), 2 = airlift (cyan)

    pub x1: f32,
    pub y1: f32,
    pub z1: f32,
    pub alpha: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct RenderZone {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub radius: f32,

    pub owner: f32,      // -1 neutral, 0 blue, 1 red
    pub progress: f32,   // -1.0 (red) .. 0.0 .. +1.0 (blue)
    pub contesting: f32, // 0 or 1
    pub rate: f32,       // net capture velocity
}

/// Flat HUD & telemetry snapshot read directly by JS in a single Float32Array view.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct HudSnapshot {
    pub match_time: f32,
    pub score_blue: f32,
    pub score_red: f32,
    pub rate_blue: f32,
    pub rate_red: f32,

    pub winner: f32,
    pub win_reason: f32,
    pub req_blue: f32,
    pub req_red: f32,

    pub units_blue: f32,
    pub units_red: f32,
    pub selected_count: f32,
    pub selected_primary_id: f32,

    pub selected_kind: f32,
    pub selected_hp: f32,
    pub selected_max_hp: f32,
    pub selected_ammo: f32,

    pub selected_max_ammo: f32,
    pub selected_cargo: f32,
    pub selected_order: f32,
    pub sfx_flags: f32,

    pub render_unit_total: f32,
    pub render_proj_count: f32,
    pub render_particle_count: f32,
    pub render_beam_count: f32,

    pub kind_offsets: [f32; NUM_UNIT_KINDS],
    pub kind_counts: [f32; NUM_UNIT_KINDS],

    pub ai_blue_enabled: f32,
    pub paused: f32,
    pub sim_speed: f32,
    pub tick_count: f32,

    pub support_refund_count: f32,
    pub support_refund_last: f32,
    pub selected_speed_kmh: f32,
    pub selected_max_speed_kmh: f32,
    pub selected_accel_ms2: f32,
}

pub const SFX_CANNON: u32 = 1 << 0;
pub const SFX_ROCKET: u32 = 1 << 1;
pub const SFX_RIFLE: u32 = 1 << 2;
pub const SFX_EXPLOSION: u32 = 1 << 3;
pub const SFX_REPAIR: u32 = 1 << 4;
pub const SFX_CAPTURE: u32 = 1 << 5;
pub const SFX_AIRLIFT: u32 = 1 << 6;
pub const SFX_VICTORY: u32 = 1 << 7;
pub const SFX_REFUND: u32 = 1 << 8;

#[derive(Clone, Copy, Default)]
pub struct Projectile {
    pub alive: bool,
    pub interception_checked: bool,
    pub faction: u8,
    pub source_record: usize,
    pub attacker_kind: u8,
    pub kind: u8, // 0=shell, 1=rocket, 2=bullet, 3=AA, 4=artillery, 5=flak, 6=heli missile
    pub homing_target: i16,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub vx: f32,
    pub vy: f32,
    pub vz: f32,
    pub damage: f32,
    pub splash: f32,
    pub ttl: f32,
    pub vs_armor_mult: f32,
    pub vs_air_mult: f32,
}

#[derive(Clone, Copy, Default)]
pub struct Particle {
    pub alive: bool,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub vx: f32,
    pub vy: f32,
    pub vz: f32,
    pub size: f32,
    pub grow: f32,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub life: f32,
    pub max_life: f32,
    pub gravity: f32,
}

#[derive(Clone, Copy)]
pub struct Zone {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub radius: f32,
    pub owner: i8,
    pub progress: f32,
    pub contesting: bool,
    pub rate: f32,
}

pub struct Units {
    pub alive: [bool; MAX_UNITS],
    pub kind: [UnitKind; MAX_UNITS],
    pub faction: [u8; MAX_UNITS],
    pub selected: [bool; MAX_UNITS],
    pub engaged: [bool; MAX_UNITS],

    pub x: [f32; MAX_UNITS],
    pub y: [f32; MAX_UNITS],
    pub z: [f32; MAX_UNITS],
    pub vx: [f32; MAX_UNITS],
    pub vz: [f32; MAX_UNITS],
    pub speed_kmh: [f32; MAX_UNITS],
    pub accel_ms2: [f32; MAX_UNITS],
    pub yaw: [f32; MAX_UNITS],
    pub turret_yaw: [f32; MAX_UNITS],
    pub rotor_angle: [f32; MAX_UNITS],
    pub pitch: [f32; MAX_UNITS],
    pub recoil: [f32; MAX_UNITS],
    pub stride: [f32; MAX_UNITS],

    pub hp: [f32; MAX_UNITS],
    pub extra_ammo: [[f32; 2]; MAX_UNITS],
    pub extra_cd: [[f32; 2]; MAX_UNITS],
    pub ammo: [f32; MAX_UNITS],
    pub stationary_ticks: [u16; MAX_UNITS],
    pub movement_lock: [u16; MAX_UNITS],
    pub cooldown: [f32; MAX_UNITS],
    pub burst_left: [u8; MAX_UNITS],
    pub burst_timer: [f32; MAX_UNITS],
    pub burst_target: [i16; MAX_UNITS],
    pub facing_source: [Option<(usize,f32)>; MAX_UNITS],
    pub last_damage: [Option<u32>; MAX_UNITS],
    pub hit_flash: [f32; MAX_UNITS],
    pub repair_fx: [f32; MAX_UNITS],
    pub resupply_fx: [f32; MAX_UNITS],

    pub order: [OrderKind; MAX_UNITS],
    pub order_x: [f32; MAX_UNITS],
    pub order_z: [f32; MAX_UNITS],
    pub target_id: [i16; MAX_UNITS],

    pub embarked_in: [i16; MAX_UNITS],
    pub cargo_count: [u8; MAX_UNITS],
    pub cargo_slots: [[i16; MAX_CARGO]; MAX_UNITS],
    pub unload_ticks: [u32; MAX_UNITS],
    pub hover_low: [bool; MAX_UNITS],
}

impl Units {
    // A resupply order without a truck sends the unit to HQ for buyback.
    // Keep the underlying order interruptible while the unit travels home.
    pub fn effective_order(&self, i: usize) -> OrderKind {
        match self.order[i] {
            OrderKind::ResupplyAt if self.target_id[i] < 0 => OrderKind::LeaveBattle,
            order => order,
        }
    }

    pub fn lowest_pool(&self, i: usize, st: UnitStats) -> f32 {
        let mut ratio = self.ammo[i] / st.max_ammo;
        for (j, cap) in st.extra_capacity.into_iter().enumerate() {
            if cap > 0.0 { ratio = ratio.min(self.extra_ammo[i][j] / cap); }
        }
        ratio
    }

    // One full extra pool costs the same supply as one full primary pool.
    // Split the available budget proportionally across missing fractions.
    pub fn refill(&mut self, i: usize, st: UnitStats, budget: f32) -> f32 {
        let mut need = st.max_ammo - self.ammo[i];
        for (j, cap) in st.extra_capacity.into_iter().enumerate() {
            if cap > 0.0 { need += (cap - self.extra_ammo[i][j]) * st.max_ammo / cap; }
        }
        if need <= 0.0 || budget <= 0.0 { return 0.0; }
        let fraction = (budget / need).min(1.0);
        self.ammo[i] += (st.max_ammo - self.ammo[i]) * fraction;
        for (j, cap) in st.extra_capacity.into_iter().enumerate() {
            self.extra_ammo[i][j] += (cap - self.extra_ammo[i][j]) * fraction;
        }
        budget.min(need)
    }

    pub fn new() -> Self {
        Self {
            alive: [false; MAX_UNITS],
            kind: [UnitKind::Tank; MAX_UNITS],
            faction: [0; MAX_UNITS],
            selected: [false; MAX_UNITS],
            engaged: [false; MAX_UNITS],

            x: [0.0; MAX_UNITS],
            y: [0.0; MAX_UNITS],
            z: [0.0; MAX_UNITS],
            vx: [0.0; MAX_UNITS],
            vz: [0.0; MAX_UNITS],
            speed_kmh: [0.0; MAX_UNITS],
            accel_ms2: [0.0; MAX_UNITS],
            yaw: [0.0; MAX_UNITS],
            turret_yaw: [0.0; MAX_UNITS],
            rotor_angle: [0.0; MAX_UNITS],
            pitch: [0.0; MAX_UNITS],
            recoil: [0.0; MAX_UNITS],
            stride: [0.0; MAX_UNITS],

            hp: [0.0; MAX_UNITS],
            extra_ammo: [[0.0; 2]; MAX_UNITS],
            extra_cd: [[0.0; 2]; MAX_UNITS],
            ammo: [0.0; MAX_UNITS],
            stationary_ticks: [0; MAX_UNITS],
            movement_lock: [0; MAX_UNITS],
            cooldown: [0.0; MAX_UNITS],
            burst_left: [0; MAX_UNITS],
            burst_timer: [0.0; MAX_UNITS],
            burst_target: [-1; MAX_UNITS],
            facing_source: [None; MAX_UNITS],
            last_damage: [None; MAX_UNITS],
            hit_flash: [0.0; MAX_UNITS],
            repair_fx: [0.0; MAX_UNITS],
            resupply_fx: [0.0; MAX_UNITS],

            order: [OrderKind::Idle; MAX_UNITS],
            order_x: [0.0; MAX_UNITS],
            order_z: [0.0; MAX_UNITS],
            target_id: [-1; MAX_UNITS],

            embarked_in: [-1; MAX_UNITS],
            cargo_count: [0; MAX_UNITS],
            cargo_slots: [[-1; MAX_CARGO]; MAX_UNITS],
            unload_ticks: [0; MAX_UNITS],
            hover_low: [false; MAX_UNITS],
        }
    }

    pub fn alloc(&mut self) -> Option<usize> {
        for i in 0..MAX_UNITS {
            if !self.alive[i] {
                return Some(i);
            }
        }
        None
    }
}

#[derive(Default)]
pub struct TeamControl {
    pub first_buy: Option<UnitKind>,
    pub always_one: [Option<UnitKind>; 3],
    pub commander: Option<CommanderBrain>,
    pub partners: [Option<CommanderBrain>;2],
    pub pilots: [Option<HeliBrain>; NUM_UNIT_KINDS],
    pub scripted: [bool; NUM_UNIT_KINDS],
}

pub struct ControllerOverride {
    pub choice: i32,
    pub brain: Option<HeliBrain>,
}

pub struct World {
    pub overrides: std::collections::HashMap<usize,ControllerOverride>,
    pub records: Vec<[f32;7]>,
    pub record_id: [usize;MAX_UNITS],
    pub matchup: Option<Box<[TeamControl; 2]>>,
    pub rng: Rng,
    pub tick: u32,
    pub match_seed: u64,
    pub waypoints: Vec<std::collections::VecDeque<(OrderKind, f32, f32)>>,
    pub servicing: [Option<(usize,u32)>; MAX_UNITS],
    pub manual_path: [bool; MAX_UNITS],
    pub follow_birth: [u32; MAX_UNITS],
    pub show_routes: bool,
    pub heading_goal: [Option<(f32,f32)>; MAX_UNITS],
    pub route_lines: Vec<f32>,
    muzzle_clouds: Vec<([f32; 6], u32)>, // world origin, direction, birth tick
    pub impact_clouds: Vec<(usize, u32)>, // crater index and birth tick
    ground_delta: Vec<f32>,
    pub visible_impacts: Vec<[f32;5]>, // x, y, z, radius and age in seconds
    pub interceptions: Vec<[f32; 6]>, // tick, position, source and interceptor record indices
    pub craters: Vec<[f32; 4]>, // x, ground y, z, visual radius
    pub wrecks: Vec<RenderUnit>,
    pub visible_wrecks: Vec<RenderUnit>,
    pub left_hq: [bool; MAX_UNITS],
    pub spawn_tick: [u32; MAX_UNITS],
    pub diagnostics: Vec<f32>,
    pub match_time: f32,
    pub paused: bool,
    pub sim_speed: f32,
    pub ai_blue_enabled: bool,
    pub fog_enabled: bool,
    pub camera_observer: Option<(usize,usize)>, // slot and lifetime record
    pub pilot_kind: UnitKind,
    pub heli_nn_enabled: bool,
    pub heli_brain: HeliBrain,
    pub nn_telemetry: NnTelemetry,

    pub cmd_nn_enabled: bool,
    pub cmd_brain: CommanderBrain,
    // Per team, newest first: tick, controller, first zone, second zone, posture, purchase.
    pub orders_log: [[[f32; 6]; 6]; 6],
    pub commanders: usize,
    pub seat: usize, // current decision pass, restored to zero between passes
    pub unit_seat: [usize; MAX_UNITS],
    pub zone_assignment: [u8; MAX_UNITS],
    pub zone_counts: [[u16; NUM_ZONES]; 6],
    pub buyer: [usize;2],
    pub buyer_since: [u32;2],
    pub cmd_telemetry: CmdTelemetry,

    pub fog_blue: Box<[u8]>,
    pub display_fog: Box<[u8]>,
    pub display_origin: Option<(UnitKind, f32, f32, f32)>,
    pub fog_blue_smooth: Box<[u8]>,
    pub spotted_by: [[bool; MAX_UNITS]; 2],
    pub oracle: crate::oracle::Observations,

    pub terrain: crate::navigation::Terrain,
    pub scenery: crate::fog::Scenery,
    pub building_stages: Vec<u8>, // obstacle index, 0 intact .. 10 rubble
    pub buildings: Vec<usize>,
    pub routes: Vec<crate::navigation::Route>,
    // A garrisoned squad returns to the same safe ground it entered from.
    pub entrances: Vec<Option<(f32,f32)>>,
    pub obstacles: Box<[Obstacle]>,
    pub obstacle_len: usize,
    pub(crate) base_obstacles: usize,
    pub forests: crate::obstacles::Forests,
    pub lanes: crate::obstacles::Lanes,

    pub blue_heli_damage: f32,
    pub blue_heli_armor_kills: u32,
    pub blue_heli_resupply_ticks: u32,
    pub support_refund_count: u32,
    pub support_refund_last: f32,

    pub captures: [u32; 2],
    pub score: [f32; 2],
    pub score_rate: [f32; 2],
    pub requisition: [f32; 2],
    pub income_remainder: [f32; 2],
    // Worker evaluation policy survives scenario resets. Live worlds retain defaults.
    pub full_evaluation: bool,
    pub ignore_match_end: bool,
    pub heli_stop: u8,
    pub winner: i8,
    pub win_reason: u8,
    pub sfx_flags: u32,

    pub zones: [Zone; NUM_ZONES],
    pub units: Box<Units>,
    pub projectiles: Box<[Projectile]>,
    pub particles: Box<[Particle]>,

    pub opening_bought: [bool; 2],
    pub ai_timer: [f32; 2],

    pub render_units: Box<[RenderUnit]>,
    pub render_projectiles: Box<[RenderProjectile]>,
    pub render_particles: Box<[RenderParticle]>,
    pub render_beams: Box<[RenderBeam]>,
    pub render_zones: [RenderZone; NUM_ZONES],
    pub hud: HudSnapshot,

    pub render_beam_len: usize,
}

impl World {
    pub fn controller_override(&self, i: usize) -> Option<&ControllerOverride> {
        if self.overrides.is_empty() { return None; }
        self.overrides.get(&i).or_else(|| self.overrides.get(&(MAX_UNITS +
            self.units.faction[i] as usize * NUM_UNIT_KINDS + self.units.kind[i] as usize)))
    }

    pub fn set_team_size(&mut self, size:usize) {
        self.zone_assignment.fill(u8::MAX);
        self.commanders=size.clamp(1,3);
        self.buyer=[0;2];
        self.buyer_since=[self.tick;2];
        let mut next=[0;2];
        for i in 0..MAX_UNITS {
            if !self.units.alive[i] { continue; }
            let side=self.units.faction[i] as usize;
            self.unit_seat[i]=next[side];
            next[side]=(next[side]+1)%self.commanders;
        }
    }

    // One treasury and one opening doctrine per side. Rotate after each buy,
    // or after five seconds without one so a saving network cannot veto allies.
    pub fn purchase_turn(&mut self, faction:u8)->bool {
        let f=faction as usize;
        if self.tick.wrapping_sub(self.buyer_since[f])>=300 {
            self.buyer[f]=(self.buyer[f]+1)%self.commanders;
            self.buyer_since[f]=self.tick;
        }
        self.buyer[f]==self.seat
    }

    pub fn commander_brain(&self,side:usize,seat:usize)->Option<&CommanderBrain>{
        let team=&self.matchup.as_ref()?[side];
        if seat==0 {team.commander.as_ref()} else {team.partners.get(seat-1)?.as_ref()}
    }

    pub fn commander_mode(&self, side: usize) -> u8 {
        self.seat_mode(side,self.seat)
    }

    pub fn seat_mode(&self, side:usize, seat:usize)->u8 {
        if side == 0 && self.cmd_nn_enabled { return 2; }
        if side == 0 && !self.ai_blue_enabled { return 0; }
        if self.commander_brain(side,seat).is_some() { 2 } else { 1 }
    }

    pub fn log_orders(&mut self, faction: u8, zones: [usize; 2], posture: Option<f32>, purchase: i32) {
        let log = &mut self.orders_log[faction as usize+2*self.seat];
        log.rotate_right(1);
        log[0] = [self.tick as f32, if posture.is_some() {2.} else {1.},
            zones[0] as f32, zones[1] as f32, posture.unwrap_or_default(), purchase as f32];
    }

    pub fn new(seed: u64) -> Self {
        let zones = std::array::from_fn(|i| {
            let (x,z)=OBJECTIVES[i];
            Zone { x, z, y:terrain_height(x,z), radius:if i==1 {62.} else {58.},
                owner:-1, progress:0., contesting:false, rate:0. }
        });

        let mut rng = Rng::new(seed);
        let heli_brain = HeliBrain::new_random(12, &mut rng);
        let cmd_brain = CommanderBrain::new_random(12, &mut rng);
        let (mut obstacles, base_obstacles) = generate_map_obstacles();
        let mut terrain=crate::navigation::Terrain::new(&obstacles[..base_obstacles]);
        let (forests,lanes,obstacle_len)=crate::obstacles::populate_map(seed,&mut obstacles,base_obstacles);
        terrain.update_scenery(&obstacles[base_obstacles..obstacle_len]);

        let mut w = Self {
            rng,
            tick: 0,
            match_seed: seed,
            waypoints: (0..MAX_UNITS).map(|_| Default::default()).collect(),
            servicing: [None; MAX_UNITS],
            manual_path: [false; MAX_UNITS],
            follow_birth: [0; MAX_UNITS],
            show_routes: false,
            heading_goal: [None; MAX_UNITS],
            route_lines: vec![],
            ground_delta: Vec::new(),
            visible_impacts: vec![],
            interceptions: vec![],
            craters: vec![],
            muzzle_clouds: vec![],
            impact_clouds: vec![],
            wrecks: vec![],
            visible_wrecks: vec![],
            left_hq: [false; MAX_UNITS],
            spawn_tick: [0; MAX_UNITS],
            diagnostics: Vec::new(),
            match_time: 0.0,
            paused: false,
            sim_speed: 1.0,
            ai_blue_enabled: false,
            fog_enabled: true,
            camera_observer: None,
            overrides: Default::default(),
            records: Vec::new(),
            record_id: [0;MAX_UNITS],
            matchup: None,
            pilot_kind: UnitKind::AttackHeli,
            heli_nn_enabled: false,
            heli_brain,
            nn_telemetry: NnTelemetry::default(),

            cmd_nn_enabled: false,
            cmd_brain,
            orders_log: Default::default(),
            zone_assignment: [u8::MAX; MAX_UNITS],
            zone_counts: Default::default(),
            commanders:1, seat:0, unit_seat:[0;MAX_UNITS], buyer:[0;2], buyer_since:[0;2],
            cmd_telemetry: CmdTelemetry::default(),

            fog_blue: vec![0u8; FOG_CELLS].into_boxed_slice(),
            display_fog: vec![0; FOG_CELLS].into_boxed_slice(),
            display_origin: None,
            fog_blue_smooth: vec![0u8; FOG_CELLS].into_boxed_slice(),
            spotted_by: [[false; MAX_UNITS]; 2],
            oracle: Default::default(),

            building_stages: vec![0; obstacles.len()],
            buildings: (0..obstacle_len).filter(|&i| obstacles[i].kind==4.).collect(),
            scenery: crate::fog::Scenery::new(&obstacles[..obstacle_len]),
            terrain, forests, lanes, base_obstacles,
            routes: (0..MAX_UNITS).map(|_| Default::default()).collect(),
            entrances: vec![None; MAX_UNITS],
            obstacles,
            obstacle_len,

            blue_heli_damage: 0.0,
            blue_heli_armor_kills: 0,
            blue_heli_resupply_ticks: 0,
            support_refund_count: 0,
            support_refund_last: 0.0,

            captures: [0; 2],
            score: [0.0, 0.0],
            score_rate: [0.0, 0.0],
            requisition: [starting_cp(); 2],
            income_remainder: [0.; 2],
            full_evaluation: false,
            ignore_match_end: false,
            heli_stop: 0,
            winner: -1,
            win_reason: 0,
            sfx_flags: 0,

            zones,
            units: Box::new(Units::new()),
            projectiles: vec![Projectile::default(); MAX_PROJECTILES].into_boxed_slice(),
            particles: vec![Particle::default(); MAX_PARTICLES].into_boxed_slice(),

            opening_bought: [false;2],
            ai_timer: [0.15, 0.25],

            render_units: vec![RenderUnit::default(); MAX_UNITS].into_boxed_slice(),
            render_projectiles: vec![RenderProjectile::default(); MAX_PROJECTILES].into_boxed_slice(),
            render_particles: vec![RenderParticle::default(); MAX_PARTICLES].into_boxed_slice(),
            render_beams: vec![RenderBeam::default(); MAX_BEAMS].into_boxed_slice(),
            render_zones: [RenderZone::default(); NUM_ZONES],
            hud: HudSnapshot::default(),
            render_beam_len: 0,
        };

        w.setup_starting_armies();
        w.update_fog_of_war(true);
        w.fog_blue_smooth.copy_from_slice(&w.fog_blue);
        w.pack_render_buffers();
        w
    }

    pub fn standing_house(&self, x:f32, z:f32) -> Option<Obstacle> {
        self.buildings.iter().copied().find_map(|i| {
            let o=self.obstacles[i];
            (self.building_stages[i]<10 && (x-o.x).abs()<=6.*o.scale &&
                (z-o.z).abs()<=5.*o.scale).then_some(o)
        })
    }

    // One stage per overlapping blast. The rubble retains its navigation
    // footprint, but no longer provides shelter or blocks sight.
    pub fn damage_buildings(&mut self,x:f32,y:f32,z:f32,radius:f32) {
        let mut changed=false;
        for &i in &self.buildings {
            let o=self.obstacles[i];
            let stage=self.building_stages[i];
            if stage==10 {continue;}
            let dx=((x-o.x).abs()-5.5*o.scale).max(0.);
            let dz=((z-o.z).abs()-4.5*o.scale).max(0.);
            let dy=(y-o.y-o.standing_height(stage)).max(0.);
            if dx*dx+dy*dy+dz*dz>radius*radius {continue;}
            self.building_stages[i]+=1;
            changed|=stage>=2;
            if stage==9 {
                for u in 0..MAX_UNITS {
                    if self.units.x[u]!=o.x || self.units.z[u]!=o.z {continue;}
                    if let Some((a,b))=self.entrances[u].take(){
                        self.units.x[u]=a;
                        self.units.z[u]=b;
                        self.units.y[u]=self.ground_height(a,b);
                        self.routes[u]=Default::default();
                    }
                }
            }
        }
        if changed {
            self.scenery.rebuild_damaged(&self.obstacles[..self.obstacle_len],&self.building_stages);
            self.display_origin=None;
        }
    }

    pub fn forest_cover(&self, x:f32, z:f32) -> bool {
        self.forests.iter().any(|&[cx,cz,r]| (x-cx).powi(2)+(z-cz).powi(2)<=r*r)
    }

    /// Retain the worker's fixed lineup while clearing all per-match state.
    pub fn reset_evaluation(&mut self, seed: u64) {
        let size=self.commanders;
        let teams = self.matchup.take();
        self.reset_in_place(seed);
        self.matchup = teams;
        self.set_team_size(size);
    }

    /// Zero-allocation in-place reset (keeps WASM stack tiny and makes neuroevolution blazingly fast!).
    pub fn reset_in_place(&mut self, seed: u64) {
        self.rng = Rng::new(seed);
        self.tick = 0;
        self.ground_delta.clear();
        self.visible_impacts.clear();
        self.interceptions.clear();
        self.craters.clear();
        self.muzzle_clouds.clear();
        self.impact_clouds.clear();
        self.camera_observer=None;
        self.wrecks.clear();
        self.visible_wrecks.clear();
        self.route_lines.clear();
        if seed!=self.match_seed {
            (self.forests,self.lanes,self.obstacle_len)=crate::obstacles::populate_map(seed,&mut self.obstacles,self.base_obstacles);
            self.terrain.update_scenery(&self.obstacles[self.base_obstacles..self.obstacle_len]);
            self.buildings.clear();
            self.buildings.extend((0..self.obstacle_len).filter(|&i| self.obstacles[i].kind==4.));
        }
        if seed!=self.match_seed || self.building_stages.iter().any(|&stage|stage!=0) {
            self.building_stages.fill(0);
            self.scenery.rebuild(&self.obstacles[..self.obstacle_len]);
            self.display_origin=None;
        }
        self.match_seed = seed;
        self.match_time = 0.0;
        self.paused = false;
        self.sim_speed = 1.0;
        self.ai_blue_enabled = false;
        self.matchup = None;
        self.set_team_size(1);
        self.overrides.clear();
        self.records.clear();
        self.heli_nn_enabled = false;
        self.orders_log = Default::default();
        self.cmd_nn_enabled = false;
        self.cmd_telemetry.decision_seq = 0.0;
        self.cmd_telemetry.last_buy_kind = -1.0;
        self.blue_heli_damage = 0.0;
        self.blue_heli_armor_kills = 0;
        self.blue_heli_resupply_ticks = 0;
        self.support_refund_count = 0;
        self.support_refund_last = 0.0;

        self.captures = [0; 2];
        self.score = [0.0, 0.0];
        self.score_rate = [0.0, 0.0];
        self.requisition = [starting_cp(); 2];
        self.income_remainder = [0.; 2];
        self.winner = -1;
        self.win_reason = 0;
        self.sfx_flags = 0;
        self.opening_bought = [false;2];
        self.ai_timer = [0.15, 0.25];
        self.render_beam_len = 0;

        for z in self.zones.iter_mut() {
            z.owner = -1;
            z.progress = 0.0;
            z.contesting = false;
            z.rate = 0.0;
        }
        for i in 0..MAX_UNITS {
            self.units.alive[i] = false;
            self.units.selected[i] = false;
            self.units.embarked_in[i] = -1;
            self.units.cargo_count[i] = 0;
        }
        for p in self.projectiles.iter_mut() {
            p.alive = false;
        }
        for pt in self.particles.iter_mut() {
            pt.alive = false;
        }
        self.fog_blue.fill(0);
        self.fog_blue_smooth.fill(0);
        self.spotted_by[0].fill(false);
        self.spotted_by[1].fill(false);
        self.oracle = Default::default();
        self.setup_starting_armies();
        self.update_fog_of_war(true);
        self.fog_blue_smooth.copy_from_slice(&self.fog_blue);
    }

    pub fn hq_pos(faction: u8) -> (f32, f32) {
        if faction == FACTION_BLUE {
            (-HQ_X, 0.0)
        } else {
            (HQ_X, 0.0)
        }
    }

    pub fn count_faction_units(&self, faction: u8) -> usize {
        let mut c = 0;
        for i in 0..MAX_UNITS {
            if self.units.alive[i] && self.units.faction[i] == faction {
                c += 1;
            }
        }
        c
    }

    pub fn spawn_unit(&mut self, kind: UnitKind, faction: u8, x: f32, z: f32) -> Option<usize> {
        let slot = self.units.alloc()?;
        self.zone_assignment[slot] = u8::MAX;
        self.unit_seat[slot]=self.seat;
        self.oracle.seen[slot] = false;
        let stats = kind.stats();
        self.routes[slot] = Default::default();
        self.entrances[slot] = None;
        let (x,z) = if kind.is_air() { (x,z) } else { self.terrain.nearest((x,z),stats.radius) };
        let gy = self.ground_height(x, z);
        let y = gy + stats.cruise_alt;
        let yaw = if faction == FACTION_BLUE {
            0.0
        } else {
            core::f32::consts::PI
        };

        self.heading_goal[slot] = None;
        self.waypoints[slot].clear();
        self.servicing[slot] = None;
        self.manual_path[slot] = false;
        let (hx,hz)=Self::hq_pos(faction);
        self.left_hq[slot]=(x-hx).hypot(z-hz)>=HQ_RETURN_RADIUS;
        self.spawn_tick[slot] = self.tick;
        self.overrides.remove(&slot);
        self.record_id[slot] = self.records.len();
        self.records.push([slot as f32, faction as f32, kind as u8 as f32, self.tick as f32, 0., 0., 0.]);
        self.units.alive[slot] = true;
        self.units.kind[slot] = kind;
        self.units.faction[slot] = faction;
        self.units.selected[slot] = false;
        self.units.engaged[slot] = false;

        self.units.x[slot] = x;
        self.units.y[slot] = y;
        self.units.z[slot] = z;
        self.units.vx[slot] = 0.0;
        self.units.vz[slot] = 0.0;
        self.units.speed_kmh[slot] = 0.0;
        self.units.accel_ms2[slot] = 0.0;
        self.units.yaw[slot] = yaw;
        self.units.turret_yaw[slot] = 0.0;
        self.units.rotor_angle[slot] = self.rng.range(0.0, core::f32::consts::TAU);
        self.units.pitch[slot] = 0.0;
        self.units.recoil[slot] = 0.0;
        self.units.stride[slot] = 0.0;

        self.units.hp[slot] = stats.max_hp;
        self.units.extra_ammo[slot] = stats.extra_capacity;
        self.units.extra_cd[slot] = [0.0; 2];
        self.units.ammo[slot] = stats.max_ammo;
        self.units.stationary_ticks[slot] = 0;
        self.units.movement_lock[slot] = 0;
        self.units.cooldown[slot] = self.rng.range(0.0, 0.25);
        self.units.burst_left[slot] = 0;
        self.units.burst_timer[slot] = 0.0;
        self.units.burst_target[slot] = -1;
        self.units.last_damage[slot] = None;
        self.units.facing_source[slot] = None;
        self.units.hit_flash[slot] = 0.0;
        self.units.repair_fx[slot] = 0.0;
        self.units.resupply_fx[slot] = 0.0;

        self.units.order[slot] = OrderKind::Idle;
        self.units.order_x[slot] = x;
        self.units.order_z[slot] = z;
        self.units.target_id[slot] = -1;

        self.units.embarked_in[slot] = -1;
        self.units.cargo_count[slot] = 0;
        self.units.cargo_slots[slot] = [-1; MAX_CARGO];
        self.units.unload_ticks[slot] = 0;
        self.units.hover_low[slot] = false;

        Some(slot)
    }

    /// Stage combined-arms task forces forward on the 1 km battlefield so tactical action erupts quickly.
    pub fn setup_starting_armies(&mut self) {
        for faction in [FACTION_BLUE, FACTION_RED] {
            let dir = if faction == FACTION_BLUE { 1.0 } else { -1.0 };
            let fwd_x = -dir * STAGING_X; // Forward staging ridge facing Central Bravo & flanks

            // Keep the original spawn order for full armies. Smaller starts use a mixed subset.
            let formation = [
                (UnitKind::Tank, fwd_x + dir * 24.0, 0.0),
                (UnitKind::Tank, fwd_x + dir * 6.0, -34.0),
                (UnitKind::Tank, fwd_x + dir * 6.0, 34.0),
                (UnitKind::AttackHeli, fwd_x - dir * 12.0, -68.0),
                (UnitKind::AttackHeli, fwd_x - dir * 12.0, 68.0),
                (UnitKind::TransportHeli, fwd_x - dir * 40.0, -24.0),
                (UnitKind::Infantry, fwd_x + dir * 18.0, -54.0),
                (UnitKind::Infantry, fwd_x + dir * 18.0, 54.0),
                (UnitKind::Infantry, fwd_x - dir * 28.0, -32.0),
                (UnitKind::Stryker, fwd_x - dir * 28.0, -14.0),
                (UnitKind::SupportVehicle, fwd_x - dir * 24.0, 12.0),
                (UnitKind::SupportVehicle, fwd_x - dir * 32.0, -56.0),
                (UnitKind::AntiAir, fwd_x - dir * 18.0, -18.0),
                (UnitKind::Artillery, fwd_x - dir * 75.0, 26.0),
            ];
            // Reserve carrier slots within the chosen army size, including
            // small starts and presets that allow only one squad per vehicle.
            let priority = [0,6,9,3,7,12,1,5,13,8,4,2,10,11];
            let selected = &priority[..starting_units().min(formation.len())];
            let capacity = cargo_limit().clamp(1, MAX_CARGO);
            let squads = selected.iter().filter(|&&i| formation[i].0 == UnitKind::Infantry).count();
            let seats = selected.iter().filter(|&&i| formation[i].0.is_transport()).count();
            let mut missing = squads.div_ceil(capacity).saturating_sub(seats);
            let mut formation = formation;
            for &i in selected.iter().rev() {
                if missing == 0 { break; }
                if formation[i].0 != UnitKind::Infantry && !formation[i].0.is_transport() {
                    formation[i].0 = UnitKind::Stryker;
                    missing -= 1;
                }
            }
            let mut passengers = [0; 3];
            let mut carriers = [0; 3];
            let (mut loaded,mut vehicles) = (0,0);
            for (index,(kind,x,z)) in formation.into_iter().enumerate() {
                if !selected.contains(&index) { continue; }
                if let Some(id) = self.spawn_unit(kind,faction,x,z) {
                    if kind.is_transport() { carriers[vehicles]=id; vehicles+=1; }
                    if kind == UnitKind::Infantry { passengers[loaded]=id; loaded+=1; }
                }
            }
            for (j,&inf) in passengers[..loaded].iter().enumerate() {
                self.embark_unit(inf,carriers[j % vehicles]);
            }
        }
    }

    // Only use seats still in the deployment area. Never recall a field
    // vehicle, intercept a manual order or board a vehicle being sold.
    pub fn infantry_ride(&self, faction: u8) -> InfantryRide {
        let (hx,hz) = Self::hq_pos(faction);
        let limit = cargo_limit();
        let eligible = (0..MAX_UNITS).filter(|&i| {
            self.units.alive[i] && self.units.faction[i] == faction
                && self.units.kind[i].is_transport() && !self.manual_path[i]
                && !self.left_hq[i] && (self.units.cargo_count[i] as usize) < limit
                && self.units.unload_ticks[i] == 0
                && (self.units.order[i]!=OrderKind::UnloadAt ||
                    (self.units.order_x[i]-hx).hypot(self.units.order_z[i]-hz) > HQ_RETURN_RADIUS)
                && matches!(self.units.order[i],OrderKind::Idle | OrderKind::Move | OrderKind::AttackMove | OrderKind::UnloadAt)
                && (self.units.x[i]-hx).hypot(self.units.z[i]-hz) < HQ_RETURN_RADIUS
        });
        if let Some(i) = eligible.min_by_key(|&i| (self.unit_seat[i]!=self.seat, self.units.cargo_count[i])) {
            return InfantryRide::Seat(i);
        }
        // A required air transport can satisfy both purchases at once.
        if let Some(teams) = &self.matchup {
            for &kind in teams[faction as usize].always_one.iter().flatten() {
                if kind.is_transport() && !(0..MAX_UNITS).any(|i| self.units.alive[i]
                    && self.units.faction[i]==faction && self.units.kind[i]==kind
                    && self.units.effective_order(i)!=OrderKind::LeaveBattle) {
                    return InfantryRide::Buy(kind);
                }
            }
        }
        InfantryRide::Buy(UnitKind::Stryker)
    }

    pub fn try_produce_unit(&mut self, faction: u8, kind: UnitKind) -> i32 {
        if self.winner >= 0 { return -1; }
        let ride = (kind == UnitKind::Infantry).then(|| self.infantry_ride(faction));
        let slots = if matches!(ride, Some(InfantryRide::Buy(_))) { 2 } else { 1 };
        let cost = kind.stats().cost + ride.map_or(0., InfantryRide::extra_cost);
        let f = faction as usize;
        // Reserve the entire purchase before spending, recording either unit
        // or advancing the commander rotation.
        if self.count_faction_units(faction) + slots > faction_limit() { return -2; }
        if self.requisition[f] < cost { return -3; }
        if self.units.alive.iter().filter(|&&alive| !alive).take(slots).count() < slots { return -4; }

        let slot = if let Some(ride) = ride {
            let (x,z) = Self::hq_pos(faction);
            let squad = self.spawn_unit(kind,faction,x,z).unwrap();
            let carrier = match ride {
                InfantryRide::Seat(i) => i,
                InfantryRide::Buy(vehicle) => self.deploy_vehicle(faction, vehicle),
            };
            self.embark_unit(squad,carrier);
            squad
        } else {
            self.deploy_vehicle(faction,kind)
        };
        self.requisition[f] -= cost;
        self.buyer[f]=(self.seat+1)%self.commanders;
        self.buyer_since[f]=self.tick;
        slot as i32
    }

    fn deploy_vehicle(&mut self, faction: u8, kind: UnitKind) -> usize {
        let (hx, hz) = Self::hq_pos(faction);
        let dir = if faction == FACTION_BLUE { 1.0 } else { -1.0 };
        let random_x = hx + dir * self.rng.range(24.0, 54.0);
        let random_z = hz + self.rng.range(-55.0, 55.0);
        let radius = kind.stats().radius;
        let clearance = |x:f32,z:f32| {
            if !kind.is_air() && !self.terrain.free((x,z),radius) { return f32::NEG_INFINITY; }
            let mut gap = f32::INFINITY;
            for j in 0..MAX_UNITS {
                if !self.units.alive[j] || self.units.embarked_in[j]>=0 ||
                    self.units.kind[j].is_air()!=kind.is_air() { continue; }
                let d=(x-self.units.x[j]).hypot(z-self.units.z[j]);
                gap=gap.min(d-radius-self.units.kind[j].stats().radius-3.);
            }
            gap
        };
        // Keep transport spawns inside the boarding area, off the exit lane.
        let mut spawn=(random_x,random_z);
        let mut best=f32::NEG_INFINITY;
        for n in 0..=48 {
            let (x,z)=if n==0 {
                if kind.is_transport() { (hx+dir*28., random_z.signum()*18.) }
                else { (random_x,random_z) }
            } else { (hx+dir*(54.-((n-1)%4) as f32*10.),hz-55.+((n-1)/4) as f32*10.) };
            if kind.is_transport() && (x-hx).hypot(z-hz)>=HQ_RETURN_RADIUS { continue; }
            let gap=clearance(x,z);
            if gap>best { best=gap; spawn=(x,z); }
            if gap>=0. {break;}
        }
        let (ox,oz)=spawn;
        let slot = self.spawn_unit(kind, faction, ox, oz).unwrap();
        self.units.order[slot] = OrderKind::AttackMove;
        self.units.order_x[slot] = hx + dir * 130.0;
        self.units.order_z[slot] = oz;
        slot
    }

    #[inline]
    pub fn push_beam(&mut self, x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32, kind: f32, alpha: f32) {
        if self.render_beam_len < MAX_BEAMS {
            self.render_beams[self.render_beam_len] = RenderBeam {
                x0,
                y0,
                z0,
                kind,
                x1,
                y1,
                z1,
                alpha,
            };
            self.render_beam_len += 1;
        }
    }

    #[inline]
    pub fn spawn_particle(
        &mut self,
        x: f32,
        y: f32,
        z: f32,
        vx: f32,
        vy: f32,
        vz: f32,
        size: f32,
        grow: f32,
        r: f32,
        g: f32,
        b: f32,
        life: f32,
        gravity: f32,
    ) {
        for p in self.particles.iter_mut() {
            if !p.alive {
                *p = Particle {
                    alive: true,
                    x,
                    y,
                    z,
                    vx,
                    vy,
                    vz,
                    size,
                    grow,
                    r,
                    g,
                    b,
                    life,
                    max_life: life,
                    gravity,
                };
                return;
            }
        }
    }

    // Same 2 m grid and triangle diagonal as buildStaticWorldMesh.
    pub fn ground_height(&self, x: f32, z: f32) -> f32 {
        let base = terrain_height(x,z);
        if self.ground_delta.is_empty() { return base; }
        let gx = ((x+MAP_HALF)*0.5).clamp(0.,MAP_HALF);
        let gz = ((z+MAP_HALF)*0.5).clamp(0.,MAP_HALF);
        let i = (gx as usize).min(GROUND_STRIDE-2);
        let j = (gz as usize).min(GROUND_STRIDE-2);
        let (u,v) = (gx-i as f32,gz-j as f32);
        let h = &self.ground_delta[j*GROUND_STRIDE+i..];
        base + if u+v<=1. {
            h[0]*(1.-u-v)+h[1]*u+h[GROUND_STRIDE]*v
        } else {
            h[GROUND_STRIDE+1]*(u+v-1.)+h[1]*(1.-v)+h[GROUND_STRIDE]*(1.-u)
        }
    }

    fn deform_ground(&mut self, x:f32, z:f32, radius:f32) {
        if self.ground_delta.is_empty() { self.ground_delta.resize(GROUND_STRIDE*GROUND_STRIDE,0.); }
        let range = |p:f32| {
            let c = ((p+MAP_HALF)*0.5).round() as i32;
            (c-7).max(0)..=(c+7).min(MAP_HALF as i32)
        };
        for j in range(z) {
            for i in range(x) {
                let dx = i as f32*2.-MAP_HALF-x;
                let dz = j as f32*2.-MAP_HALF-z;
                let d = (dx*dx+dz*dz).sqrt()/radius;
                if d>=1.25 { continue; }
                let bowl = -1.88*(1.-(d/0.85).powi(2)).max(0.).powi(2);
                let lip = 0.58*(1.-((d-0.91)/0.34).powi(2)).max(0.).powi(2);
                let h = &mut self.ground_delta[j as usize*GROUND_STRIDE+i as usize];
                let delta = bowl+lip;
                *h = if delta<0. { h.min(delta) } else if *h>=0. { h.max(delta) } else { *h };
            }
        }
    }

    pub fn artillery_impact(&mut self, x: f32, y: f32, z: f32) {
        let phase = x * 1.731 + z * 2.197 + self.tick as f32 * 0.013;
        let radius = 8.0 + phase.sin();
        self.deform_ground(x,z,radius);
        self.impact_clouds.push((self.craters.len(),self.tick));
        self.craters.push([x,y,z,radius]);
        self.sfx_flags |= SFX_EXPLOSION;
        self.spawn_particle(x,y+1.5,z,0.,4.,0.,10.,42.,1.,0.91,0.62,0.19,0.);
        for i in 0..18 {
            let a = phase + i as f32 * 2.39996;
            let (dx,dz) = a.sin_cos();
            let f = (i*7%18) as f32/18.;
            // Low spreading dust skirt and ballistic clods.
            let speed = 4. + f*5.;
            self.spawn_particle(x+dx*radius,y+0.9,z+dz*radius,dx*speed,1.4+f,dz*speed,
                3.,4.,0.46,0.36,0.25,1.2+f,0.);
            self.spawn_particle(x,y+1.,z,dx*speed,7.+f*16.,dz*speed,
                0.9+f,0.,0.16,0.105,0.06,0.48+f,28.);
            if i<8 {
                self.spawn_particle(x+dx*2.,y+2.,z+dz*2.,dx*5.,6.+f*7.,dz*5.,
                    5.,9.,1.,0.32+f*0.35,0.04,0.38+f*0.28,3.);
            }
        }
    }

    // Animate from simulation ticks so pause, fast forward and camera changes stay in sync.
    // Signed radius identifies textured clouds. Negative opacity marks low mist.
    fn pack_impact_clouds(&mut self, mut n: usize, restricted: bool) -> usize {
        let tick = self.tick;
        self.visible_impacts.clear();
        self.impact_clouds.retain(|&(_, born)| tick.wrapping_sub(born) < 60*24);
        for &(index, born) in self.impact_clouds.iter().rev() {
            let [x,y,z,r] = self.craters[index];
            if restricted && !self.is_pos_visible_to_blue(x,z) { continue; }
            let age = tick.wrapping_sub(born) as f32 / 60.;
            if age<4. { self.visible_impacts.push([x,y,z,r,age]); }
            let phase = index as f32 * 1.57 + x * 0.23 + z * 0.41;
            for j in 0..18 {
                if n == MAX_PARTICLES { return n; }
                let mist = j < 6;
                let f = ((j*7)%17) as f32 / 17.;
                let t = age - if mist { 1.4+f*1.5 } else { 0.22+(j-6) as f32*0.16 };
                let life = if mist { 16.+f*5. } else { 7.5+f*3. };
                if t<=0. || t>=life { continue; }
                let u=t/life;
                let angle = phase + j as f32*2.4 + u*1.2;
                let (dx,dz)=angle.sin_cos();
                let spread=if mist { r*(0.75+1.8*u) } else { (1.3+u*9.)*(0.6+f) };
                let px=x+dx*spread+t*(0.52+f*0.25);
                let pz=z+dz*spread+t*0.24;
                let (py,size,shade,alpha)=if mist {
                    (self.ground_height(px,pz)+1.2+f*1.6, r*(1.2+u*1.6), 0.64+f*0.11,
                     -0.24*(t/2.).min(1.)*(1.-u).powi(2))
                } else {
                    // Fast initial lift, then a widening, slower and paler crown.
                    (y+1.5+(19.+f*12.)*(1.-(-t*0.34).exp()),
                     r*(0.54+f*0.36+1.6*u.sqrt()), 0.145+0.35*u+f*0.10,
                     0.76*(t/0.45).min(1.)*(1.-u).powf(1.45))
                };
                self.render_particles[n]=RenderParticle{x:px,y:py,z:pz,size:-size,
                    r:shade,g:shade*0.95,b:shade*0.88,alpha};
                n+=1;
            }
        }
        n
    }

    pub fn tank_muzzle_cloud(&mut self, id: usize) {
        // Match the model's turret, hull pitch and yaw transforms before recoil.
        let (st,ct) = self.units.turret_yaw[id].sin_cos();
        let (sp,cp) = (-self.units.pitch[id]).sin_cos();
        let (sy,cy) = self.units.yaw[id].sin_cos();
        let dx = ct*cp*cy-st*sy;
        let dy = ct*sp;
        let dz = ct*cp*sy+st*cy;
        let x = self.units.x[id]+6.34*dx-1.95*sp*cy;
        let y = self.units.y[id]+6.34*dy+1.95*cp;
        let z = self.units.z[id]+6.34*dz-1.95*sp*sy;
        self.muzzle_clouds.push(([x,y,z,dx,dy,dz],self.tick));
    }

    fn pack_muzzle_clouds(&mut self, mut n: usize, restricted: bool) -> usize {
        let tick = self.tick;
        self.muzzle_clouds.retain(|&(_,born)| tick.wrapping_sub(born)<240);
        for &([x,y,z,dx,dy,dz],born) in self.muzzle_clouds.iter().rev() {
            if restricted && !self.is_pos_visible_to_blue(x,z) { continue; }
            let age = tick.wrapping_sub(born) as f32/60.;
            let phase = born as f32*0.31+x*0.54+z;
            for j in 0..13 {
                if n>=MAX_PARTICLES { return n; }
                let f = ((j*7)%13) as f32/13.;
                let t = age-j as f32*0.006;
                let life = 2.1+1.9*f;
                if t<0. || t>=life { continue; }
                // The leading jet slows quickly. Later wisps roll out to the sides.
                let burst = 1.-(-8.*t).exp();
                let along = (6.2-j as f32*0.46)*burst;
                let (a,b) = (phase+j as f32*2.4+t*0.75).sin_cos();
                let spread = (0.5+f)*burst+0.58*t;
                let shade = 0.98-0.10*f-0.08*t/life;
                self.render_particles[n]=RenderParticle {
                    x:x+dx*along-dz*a*spread+t*1.15,
                    y:y+dy*along+b*spread*0.63+t*(0.65+f*0.53),
                    z:z+dz*along+dx*a*spread+t*0.32,
                    size:-(0.58+burst*(1.1+f)+t*0.92),
                    r:shade,g:shade,b:shade*0.98,
                    alpha:0.78*(1.-t/life).powi(2)/(1.+t*0.65),
                };
                n+=1;
            }
            if age<0.12 && n<MAX_PARTICLES {
                let u=age/0.12;
                self.render_particles[n]=RenderParticle {
                    x:x+dx*u,y:y+dy*u,z:z+dz*u,size:2.3+u*1.5,
                    r:1.,g:0.87,b:0.52,alpha:1.-u,
                };
                n+=1;
            }
        }
        n
    }

    // Reconstruct each plume from the wreck clock without consuming simulation RNG.
    fn pack_wreck_effects(&mut self, mut n: usize, restricted: bool) -> usize {
        for w in &self.wrecks {
            let age = self.match_time - w.cargo;
            if w.kind == 3. || age < 0. { continue; }
            let scale = match w.kind as u8 {
                0 | 6 => 1.2,
                2 => 1.4,
                1 => 1.1,
                4 => 0.85,
                _ => 1.,
            };
            let fall = if matches!(w.kind as u8, 1 | 2) {
                ((w.y - w.ground_y).max(0.) / 4.905).sqrt()
            } else { 0. };
            let t = age - fall;
            if t >= 19. || (restricted && !self.is_pos_visible_to_blue(w.x,w.z)) { continue; }
            let phase = w.x * 0.37 + w.z * 0.19;
            let mut emit = |dx, y, dz, size, [r,g,b]: [f32;3], alpha| {
                if n < MAX_PARTICLES {
                    self.render_particles[n] = RenderParticle {
                        x:w.x+dx, y, z:w.z+dz, size, r,g,b,alpha
                    };
                    n += 1;
                }
            };
            // Older smoke drifts downwind from the height where it was emitted.
            for j in 0..16 {
                let u = (age - j as f32 * 0.4).rem_euclid(6.4);
                let born = age-u;
                if born < 0. || born > fall+12. { continue; }
                let h = (w.y-4.905*born.min(fall).powi(2)).max(w.ground_y);
                let (a,b) = (phase+j as f32*2.4+u*0.4).sin_cos();
                let shade = 0.08+0.048*u;
                emit(a*scale+u*1.5,h+1.6+u*3.,b*scale+u*0.45,-scale*(2.3+u*1.45),
                     [shade,shade*0.96,shade*0.91],0.83*(1.-u/6.4)*(u*3.).min(1.)*((fall+12.-born)/4.).min(1.));
            }
            if (0.0..2.0).contains(&t) {
                for j in 0..20 {
                    let (a,b) = (phase+j as f32*2.4).sin_cos();
                    let f = ((j*13)%20) as f32/20.;
                    if j%3 == 0 {
                        let d = scale*(2.+9.*t.sqrt());
                        emit(a*d,w.ground_y+1.,b*d,-scale*(2.+3.*t),[0.52,0.41,0.29],-0.68*(1.-t/2.));
                    } else {
                        let d = scale*t*(5.+8.*f);
                        let h = 1.8+t*(4.+7.*f-6.*t);
                        if h>0. { emit(a*d,w.ground_y+h,b*d,0.52*scale,[1.,0.57,0.09],1.-t/2.); }
                    }
                }
            }
            // A second flare on landing, then short, staggered tongues of fire.
            if t < 8. {
                let flash = (1.-t.abs()*1.8).max(0.) * if t<0. {0.} else {1.};
                for j in 0..6 {
                    let (a,b) = (phase+j as f32*2.4).sin_cos();
                    let u = (age*1.7+j as f32*0.37).fract();
                    let radius = scale*(1.5+3.8*flash+1.1*u);
                    emit(a*scale*1.6,(w.y-4.905*age.min(fall).powi(2)).max(w.ground_y)+1.3+u*3.*scale,
                         b*scale*1.6,radius,[1.,0.18+0.52*flash+0.24*(1.-u),0.04+0.34*flash],
                         (1.-u*u)*((8.-t)/5.).min(1.));
                }
            }
            if w.kind == 0. && t < 4. {
                // Rolling fire pockets cool into soot as they rise past the hull.
                for j in 0..14 {
                    let u = t - j as f32*0.052;
                    if u<0. { continue; }
                    let f = ((j*9)%14) as f32/14.;
                    let life = 2.2+f;
                    if u>=life { continue; }
                    let (a,b) = (phase+j as f32*2.4+0.55*u).sin_cos();
                    let spread = (1.-(-4.*u).exp())*(2.+4.5*f);
                    let heat = (1.-u/(0.6+f*0.7)).max(0.);
                    let r = 1.6+3.8*(1.-(-3.*u).exp())+u*0.85;
                    let shade = 0.09+0.045*u;
                    emit(a*spread+u,w.ground_y+2.+u*(4.5+3.*f),b*spread,
                         -r,[shade+0.9*heat.sqrt(),shade+0.56*heat*heat,shade+0.055*heat],
                         0.94*(1.-u/life));
                }
                // A short incandescent core and a delayed pulse through the smoke.
                for delay in [0.,0.48] {
                    let u = (t-delay)/0.38;
                    if (0.0..1.0).contains(&u) {
                        emit(0.,w.ground_y+2.6+delay*6.,0.,7.+6.*u,
                             [1.,0.95-0.56*u,0.66*(1.-u)],1.-u*u);
                    }
                }
                // Glowing fragments trace short fading arcs. The turret lands at 2.3 s.
                for j in 0..12 {
                    let f = ((j*7)%12) as f32/12.;
                    let (a,b) = (phase+j as f32*2.4).sin_cos();
                    let land = t-2.3;
                    if (0.0..1.2).contains(&land) {
                        let d = 2.+4.*land;
                        emit(a*d,w.ground_y+0.65,b*d,-(1.7+land*2.),
                             [0.5,0.4,0.3],-0.54*(1.-land/1.2));
                    }
                    for k in 0..3 {
                        let u = t-0.14-f*0.25-k as f32*0.035;
                        if !(0.0..2.7).contains(&u) { continue; }
                        let h = 2.+u*(7.+9.*f-5.8*u);
                        if h<=0. { continue; }
                        let d = u*(15.-8.*f);
                        let heat = 1.-k as f32*0.32;
                        emit(a*d,w.ground_y+h,b*d,0.65*heat,
                             [1.,0.2+0.62*heat,0.13],heat*(1.-u/2.7));
                    }
                }
            }
            if n == MAX_PARTICLES { break; }
        }
        n
    }

    pub fn spawn_explosion(&mut self, x: f32, y: f32, z: f32, scale: f32) {
        self.sfx_flags |= SFX_EXPLOSION;
        // Core bright flash
        self.spawn_particle(x, y + 1.2, z, 0.0, 2.0, 0.0, 4.2 * scale, 10.0 * scale, 1.0, 0.92, 0.65, 0.22, 0.0);

        let count = (10.0 * scale).clamp(6.0, 24.0) as usize;
        for _ in 0..count {
            let a = self.rng.range(0.0, core::f32::consts::TAU);
            let spd = self.rng.range(4.0, 18.0) * scale;
            let vy = self.rng.range(5.0, 20.0) * scale;
            let warm = self.rng.next_f32();
            let ox = self.rng.range(-1.4, 1.4) * scale;
            let oz = self.rng.range(-1.4, 1.4) * scale;
            let sz = self.rng.range(1.6, 3.8) * scale;
            let life = self.rng.range(0.35, 0.78);
            self.spawn_particle(
                x + ox,
                y + 0.8,
                z + oz,
                a.cos() * spd,
                vy,
                a.sin() * spd,
                sz,
                4.2 * scale,
                1.0,
                0.32 + warm * 0.48,
                0.06,
                life,
                16.0,
            );
        }
        // Rising dark smoke plume
        for _ in 0..(count / 2).max(3) {
            let a = self.rng.range(0.0, core::f32::consts::TAU);
            let spd = self.rng.range(1.0, 5.5) * scale;
            let vy = self.rng.range(4.5, 11.0);
            let life = self.rng.range(0.9, 1.8);
            self.spawn_particle(
                x,
                y + 1.5,
                z,
                a.cos() * spd,
                vy,
                a.sin() * spd,
                2.6 * scale,
                4.8 * scale,
                0.18,
                0.19,
                0.21,
                life,
                -1.8,
            );
        }
    }

    pub fn pack_render_buffers(&mut self) {
        let mut counts = [0usize; NUM_UNIT_KINDS];
        let mut blue_alive = 0u32;
        let mut red_alive = 0u32;
        let mut sel_count = 0u32;
        let mut primary_sel: i32 = -1;

        for i in 0..MAX_UNITS {
            if !self.units.alive[i] {
                continue;
            }
            if self.units.faction[i] == FACTION_BLUE {
                blue_alive += 1;
            } else {
                red_alive += 1;
            }
            if self.units.selected[i] && self.units.embarked_in[i] < 0 {
                sel_count += 1;
                if primary_sel < 0 {
                    primary_sel = i as i32;
                }
            }
        }

        self.camera_observer=self.camera_observer.filter(|&(i,record)|
            self.units.alive[i] && self.record_id[i]==record &&
            (self.units.faction[i]==FACTION_BLUE || !self.fog_enabled));
        let observer=self.camera_observer.map(|(i,_)|i)
            .or_else(||(sel_count==1).then_some(primary_sel as usize));
        self.update_display_fog(observer);
        let mut visible = [false; MAX_UNITS];
        for (i, show) in visible.iter_mut().enumerate() {
            if !self.units.alive[i] || self.units.embarked_in[i] >= 0 { continue; }
            *show = match observer {
                Some(id) => id == i || self.observes(id, i),
                None => !self.fog_enabled || self.units.faction[i] == FACTION_BLUE
                    || self.spotted_by[FACTION_BLUE as usize][i],
            };
            if *show { counts[self.units.kind[i] as usize] += 1; }
        }

        let mut offsets = [0usize; NUM_UNIT_KINDS];
        let mut acc = 0usize;
        for k in 0..NUM_UNIT_KINDS {
            offsets[k] = acc;
            acc += counts[k];
        }
        let mut write_idx = offsets;

        for (i, show) in visible.iter().enumerate() {
            if !show { continue; }
            let kind = self.units.kind[i];
            let k = kind as usize;
            let stats = kind.stats();
            let dst = write_idx[k];
            write_idx[k] += 1;

            // Low byte holds visual flags. The high byte is the current order.
            let mut flags = (self.units.effective_order(i) as u32) << 8;
            if self.units.engaged[i] { flags |= 128; }
            if self.units.selected[i] {
                flags |= 1;
            }
            if self.units.repair_fx[i] > 0.05 {
                flags |= 2;
            }
            if self.units.resupply_fx[i] > 0.05 {
                flags |= 4;
            }
            if (kind != UnitKind::SupportVehicle && self.units.lowest_pool(i, stats) <= 0.25)
                || (kind == UnitKind::SupportVehicle && self.units.ammo[i] <= stats.max_ammo * 0.20)
            {
                flags |= 8;
            }
            if self.entrances[i].is_some() { flags |= 64; }
            let speed_sq = self.units.vx[i] * self.units.vx[i] + self.units.vz[i] * self.units.vz[i];
            if speed_sq > 0.6 || (kind == UnitKind::Infantry && speed_sq > 0.04) {
                flags |= 16;
            }
            if self.units.order[i] == OrderKind::LeaveBattle {
                flags |= 32;
            }

            let anim_yaw = match kind {
                UnitKind::Tank | UnitKind::Stryker | UnitKind::AntiAir | UnitKind::Artillery => self.units.turret_yaw[i],
                UnitKind::AttackHeli | UnitKind::TransportHeli => self.units.rotor_angle[i],
                _ => 0.0,
            };

            let cargo_or_stride = match kind {
                UnitKind::TransportHeli | UnitKind::Stryker => self.units.cargo_count[i] as f32,
                UnitKind::Infantry => self.units.stride[i],
                _ => 0.0,
            };

            let gy = self.ground_height(self.units.x[i], self.units.z[i]);

            self.render_units[dst] = RenderUnit {
                x: self.units.x[i],
                y: if kind.is_air() {self.units.y[i]} else {gy},
                z: self.units.z[i],
                yaw: self.units.yaw[i],

                anim_yaw,
                pitch: self.units.pitch[i],
                hp_ratio: (self.units.hp[i] / stats.max_hp).clamp(0.0, 1.0),
                ammo_ratio: (self.units.ammo[i] / stats.max_ammo).clamp(0.0, 1.0),

                kind: k as f32,
                faction: self.units.faction[i] as f32,
                flags: flags as f32,
                cargo: cargo_or_stride,

                unit_id: i as f32,
                ground_y: gy,
                flash: self.units.hit_flash[i],
                scale: if kind==UnitKind::Infantry { speed_sq.sqrt() } else { self.units.recoil[i] }, // tank barrel recoil stored in extra.w (0..1)
            };
        }

        self.route_lines.clear();
        for i in 0..MAX_UNITS {
            let order = self.units.order[i];
            if !self.units.alive[i] || !matches!(order,OrderKind::Move|OrderKind::AttackMove|OrderKind::Follow) {
                self.waypoints[i].clear();
                self.manual_path[i] = false;
            }
            if !visible[i] || order == OrderKind::Idle { continue; }
            let manual = self.manual_path[i];
            if !manual && (!self.show_routes || self.heading_goal[i].is_none()) { continue; }
            let goal = if manual {
                (self.units.order_x[i],self.units.order_z[i])
            } else { self.heading_goal[i].unwrap() };
            let start = self.route_lines.len();
            self.route_lines.extend([0.,i as f32,self.units.x[i],self.units.y[i],self.units.z[i]]);
            if self.units.kind[i].is_air() || self.routes[i].is_empty() {
                self.route_lines.extend([goal.0,goal.1]);
            } else {
                self.routes[i].append_points(&mut self.route_lines);
            }
            for &(_,x,z) in &self.waypoints[i] {
                self.route_lines.extend([x,z]);
            }
            self.route_lines[start] = (self.route_lines.len()-start) as f32;
        }
        self.visible_wrecks.clear();
        for wreck in &self.wrecks {
            if (observer.is_some() || self.fog_enabled) && !self.is_pos_visible_to_blue(wreck.x,wreck.z) { continue; }
            let mut pose = *wreck;
            pose.ground_y = self.ground_height(pose.x,pose.z);
            if !matches!(pose.kind as u8,1|2) { pose.y = pose.ground_y; }
            let age = (self.match_time - wreck.cargo).max(0.);
            pose.cargo = age;
            let air = matches!(pose.kind as u8,1|2);
            let infantry = pose.kind == 3.;
            let fall = if air { ((pose.y-pose.ground_y).max(0.)/4.905).sqrt() } else { 0. };
            // Wreck instances reuse the health channel for signed time since touchdown.
            pose.hp_ratio = age - fall;
            let t = age.min(fall);
            let impact = (age-fall).max(0.);
            pose.y = (pose.y - 4.905*t*t).max(pose.ground_y);
            if air {
                pose.yaw += t*1.6;
                pose.anim_yaw += 18.*t - 3.*t*t;
                pose.pitch = 0.42*(t*1.8).min(1.);
            }
            let settle = (impact/0.68).min(1.);
            pose.y += (settle*std::f32::consts::PI).sin() * if infantry { 0.05 } else { 0.45 };
            pose.flash = (1.-age*3.).max(0.) + if air { (1.-impact*3.).max(0.) * (age>=fall) as u8 as f32 } else { 0. };
            pose.scale = settle;
            self.visible_wrecks.push(pose);
        }

        // Pack projectiles (respecting Fog of War for enemy fire deep inside dark shroud)
        let mut pcount = 0usize;
        for p in self.projectiles.iter() {
            if !p.alive {
                continue;
            }
            if (observer.is_some() || (self.fog_enabled && p.faction == FACTION_RED)) && !self.is_pos_visible_to_blue(p.x, p.z) {
                continue;
            }
            let scale = match p.kind {
                0 => 2.4,  // 120mm tank shell tracer
                1 => 2.1,  // Attack heli Hydra rocket
                3 => 2.2,  // Mobile AA missile
                4 => 3.1,  // 155mm Artillery HE shell!
                5 => 1.8,  // AA 35mm rapid flak tracer
                6 => 2.4,  // Helicopter missile
                _ => 1.45, // Rifle / 30mm autocannon tracer
            };
            self.render_projectiles[pcount] = RenderProjectile {
                x: p.x,
                y: p.y,
                z: p.z,
                scale,
                vx: p.vx,
                vy: p.vy,
                vz: p.vz,
                kind_faction: (p.kind + p.faction * 8) as f32,
            };
            pcount += 1;
        }

        // Pack particles
        let mut ptcount = 0usize;
        for pt in self.particles.iter() {
            if !pt.alive || (observer.is_some() && !self.is_pos_visible_to_blue(pt.x, pt.z)) {
                continue;
            }
            let alpha = (pt.life / pt.max_life).clamp(0.0, 1.0);
            self.render_particles[ptcount] = RenderParticle {
                x: pt.x,
                y: pt.y,
                z: pt.z,
                size: pt.size,
                r: pt.r,
                g: pt.g,
                b: pt.b,
                alpha,
            };
            ptcount += 1;
        }
        ptcount=self.pack_muzzle_clouds(ptcount,observer.is_some() || self.fog_enabled);
        ptcount=self.pack_wreck_effects(ptcount,observer.is_some() || self.fog_enabled);
        ptcount=self.pack_impact_clouds(ptcount,observer.is_some() || self.fog_enabled);

        for (i, z) in self.zones.iter().enumerate() {
            self.render_zones[i] = RenderZone {
                x: z.x,
                y: z.y,
                z: z.z,
                radius: z.radius,
                owner: z.owner as f32,
                progress: z.progress,
                contesting: if z.contesting { 1.0 } else { 0.0 },
                rate: z.rate,
            };
        }

        let saccel = if primary_sel >= 0 { self.units.accel_ms2[primary_sel as usize] } else { 0.0 };
        let (skind, shp, smaxhp, sammo, smaxammo, scargo, sorder, sspd, smaxspd) = if primary_sel >= 0 {
            let idx = primary_sel as usize;
            let k = self.units.kind[idx];
            let st = k.stats();
            (
                k as u8 as f32,
                self.units.hp[idx],
                st.max_hp,
                self.units.ammo[idx],
                st.max_ammo,
                self.units.cargo_count[idx] as f32,
                self.units.effective_order(idx) as u8 as f32,
                self.units.speed_kmh[idx],
                speed_limit(k, self.units.x[idx], self.units.z[idx]) * 3.6,
            )
        } else {
            (-1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
        };

        self.hud = HudSnapshot {
            match_time: self.match_time,
            score_blue: self.score[0],
            score_red: self.score[1],
            rate_blue: self.score_rate[0],
            rate_red: self.score_rate[1],

            winner: self.winner as f32,
            win_reason: self.win_reason as f32,
            req_blue: self.requisition[0],
            req_red: self.requisition[1],

            units_blue: blue_alive as f32,
            units_red: red_alive as f32,
            selected_count: sel_count as f32,
            selected_primary_id: primary_sel as f32,

            selected_kind: skind,
            selected_hp: shp,
            selected_max_hp: smaxhp,
            selected_ammo: sammo,

            selected_max_ammo: smaxammo,
            selected_cargo: scargo,
            selected_order: sorder,
            sfx_flags: self.sfx_flags as f32,

            render_unit_total: acc as f32,
            render_proj_count: pcount as f32,
            render_particle_count: ptcount as f32,
            render_beam_count: self.render_beam_len as f32,

            kind_offsets: offsets.map(|n|n as f32),
            kind_counts: counts.map(|n|n as f32),
            ai_blue_enabled: if self.ai_blue_enabled { 1.0 } else { 0.0 },
            paused: if self.paused { 1.0 } else { 0.0 },
            sim_speed: self.sim_speed,
            tick_count: self.tick as f32,

            support_refund_count: self.support_refund_count as f32,
            support_refund_last: self.support_refund_last,
            selected_speed_kmh: sspd,
            selected_max_speed_kmh: smaxspd,
            selected_accel_ms2: saccel,
        };
    }

    #[inline]
    pub fn is_pos_visible_to_blue(&self, x: f32, z: f32) -> bool {
        let ix = (((x + MAP_HALF) / MAP_SIZE) * 64.0).floor() as i32;
        let iz = (((z + MAP_HALF) / MAP_SIZE) * 64.0).floor() as i32;
        if !(0..64).contains(&ix) || !(0..64).contains(&iz) {
            return false;
        }
        let grid = if self.display_origin.is_some() { &self.display_fog } else { &self.fog_blue };
        grid[(iz as usize) * 64 + (ix as usize)] >= 200
    }
}

// One configuration per WASM instance. Load before creating any worlds.
const GLOBAL_DEFAULTS: [f32; 20] = [
    WIN_POINTS, MAX_UNITS_PER_FACTION as f32, 260.0, 3.0, 0.25, 1.0/3.0,
    5.0, MAX_CARGO as f32, SUPPORT_REIMBURSE_RATIO, 16.0, 0.30, 0.15,
    5.6, 3.6, 3.2, 2.2, 0.22, 1.05, 0.0, 14.0,
];
thread_local! {
    static INTERCEPTION_PERCENT: std::cell::Cell<f32> = const { std::cell::Cell::new(20.) };
    static MISSILE_DAMAGE: std::cell::Cell<f32> = const { std::cell::Cell::new(240.) };
    static AIRLIFT: std::cell::Cell<[f32; 2]> = const { std::cell::Cell::new([8.0, 2.0]) };
    static SETTINGS: std::cell::RefCell<([UnitStats; NUM_UNIT_KINDS], [f32; 20])> =
        std::cell::RefCell::new((std::array::from_fn(|i| UnitKind::from_u8(i as u8).unwrap().defaults()), GLOBAL_DEFAULTS));
}
macro_rules! globals {
    ($($name:ident: $idx:literal => $ty:ty),*) => {$(
        pub fn $name() -> $ty { SETTINGS.with(|s| s.borrow().1[$idx] as $ty) }
    )*};
}
globals!(victory_points:0=>f32, faction_limit:1=>usize, starting_cp:2=>f32,
    base_income:3=>f32, kill_reward:4=>f32, offroad_factor:5=>f32,
    building_bonus:6=>f32, cargo_limit:7=>usize,
    support_radius:9=>f32, retreat_hp:10=>f32, retreat_ammo:11=>f32,
    repair_rate:12=>f32, refill_rate:13=>f32,
    repair_cost:16=>f32, refill_cost:17=>f32, match_minutes:18=>f32, starting_units:19=>usize);

pub fn vertical_speed() -> f32 { AIRLIFT.get()[0] }
pub fn unload_seconds() -> f32 { AIRLIFT.get()[1] }
pub fn missile_damage() -> f32 { MISSILE_DAMAGE.get() }
pub fn interception_percent() -> f32 { INTERCEPTION_PERCENT.get() }

// NaN reads the current field without modifying it. Row 7 holds global rules.
#[no_mangle]
pub extern "C" fn sim_setting(row: usize, col: usize, value: f32) -> f32 {
    // Ignore legacy air stats for other units, including imported presets.
    if row <= 8 && row != 7 && row != UnitKind::AntiAir as usize && matches!(col, 9 | 11) {
        return 0.;
    }
    if row == UnitKind::AntiAir as usize && col == 17 {
        if value.is_finite() { INTERCEPTION_PERCENT.set(value.round().clamp(0., 100.)); }
        return interception_percent();
    }
    if row == UnitKind::AttackHeli as usize && col == 19 {
        if value.is_finite() { MISSILE_DAMAGE.set(value.clamp(0.,1000.)); }
        return missile_damage();
    }
    if row == UnitKind::TransportHeli as usize && (17..=18).contains(&col) {
        let mut settings = AIRLIFT.get();
        if value.is_finite() {
            settings[col-17] = value;
            AIRLIFT.set(settings);
        }
        return settings[col-17];
    }
    SETTINGS.with(|s| {
        let (units, rules) = &mut *s.borrow_mut();
        // Row 7 remains match rules for saved presets.
        if row == 7 && col == 7 && value.is_finite() {
            rules[7] = value.round().clamp(1., MAX_CARGO as f32);
            return rules[7];
        }
        let slot = if row == 7 {
            rules.get_mut(col)
        } else {
            units.get_mut(if row==8 {7} else {row}).and_then(|u| {
                if col >= 17 { return u.extra_capacity.get_mut(col - 17); }
                let fields = [&mut u.cost, &mut u.max_hp, &mut u.max_ammo, &mut u.speed,
                    &mut u.acceleration, &mut u.turn_rate, &mut u.radius, &mut u.cruise_alt,
                    &mut u.ground_range, &mut u.air_range, &mut u.ground_dmg, &mut u.air_dmg,
                    &mut u.fire_cd, &mut u.splash_radius, &mut u.cap_power, &mut u.proj_speed, &mut u.response];
                fields.into_iter().nth(col)
            })
        };
        let Some(field) = slot else { return f32::NAN };
        if value.is_finite() {
            *field = if row==UnitKind::AttackHeli as usize && col==18 {
                value.round().clamp(2.,4.)
            } else { value };
        }
        *field
    })
}

impl World {
    pub fn evaluation_limit(&self, short_ticks: u32) -> u32 {
        if !self.full_evaluation { return short_ticks; }
        let minutes = match_minutes();
        if minutes > 0.0 { (minutes * 3600.0) as u32 } else { 30 * 3600 }
    }
}

#[cfg(test)]
mod smoke_tests {
    use super::*;

    #[test]
    fn muzzle_cloud_detaches_expands_and_clears() {
        let mut w=World::new(7);
        w.units.x[0]=0.; w.units.z[0]=0.; w.units.y[0]=2.;
        w.units.pitch[0]=0.; w.units.yaw[0]=0.;
        w.units.turret_yaw[0]=std::f32::consts::FRAC_PI_2;
        w.tank_muzzle_cloud(0);
        assert_eq!(w.pack_muzzle_clouds(0,false),2);
        let start=w.render_particles[0];
        assert!((start.z-6.34).abs()<0.01 && (start.y-3.95).abs()<0.01);
        w.units.x[0]=100.;
        w.tick+=18;
        assert_eq!(w.pack_muzzle_clouds(0,false),13);
        let puff=w.render_particles[0];
        assert!(puff.x.abs()<5. && puff.z>start.z && puff.size<start.size);
        assert!(puff.alpha<start.alpha && puff.r>0.85);
        assert_eq!(w.pack_muzzle_clouds(MAX_PARTICLES-1,false),MAX_PARTICLES);
        w.tick+=240;
        assert_eq!(w.pack_muzzle_clouds(0,false),0);
        assert!(w.muzzle_clouds.is_empty());
    }

    #[test]
    fn ground_crater_geometry() {
        let mut w=World::new(7);
        let base=terrain_height(0.,0.);
        w.deform_ground(0.,0.,8.);
        assert!((w.ground_height(0.,0.) - (base-1.88)).abs()<0.001);
        assert!(w.ground_height(8.,0.) > terrain_height(8.,0.)+0.3);
        assert_eq!(w.ground_height(12.,0.),terrain_height(12.,0.));
        w.deform_ground(8.,0.,8.);
        assert!((w.ground_height(0.,0.) - (base-1.88)).abs()<0.001);
        w.deform_ground(500.,500.,8.);
        assert!(w.ground_height(500.,500.) < terrain_height(500.,500.));
        w.reset_in_place(7);
        assert_eq!(w.ground_height(0.,0.),base);
    }

    #[test]
    fn tank_blast_stages() {
        let mut w=World::new(7);
        w.wrecks.push(RenderUnit{kind:0.,..Default::default()});
        for t in [0.,0.5,1.,2.5,4.,20.] {
            w.match_time=t;
            let n=w.pack_wreck_effects(0,false);
            let effects=&w.render_particles[..n];
            assert!(effects.iter().all(|p|p.size.is_finite() && p.alpha.abs()<=1.));
            assert_eq!(effects.iter().any(|p|p.size>=7. && p.g>0.8),t<1.);
            assert_eq!(effects.iter().any(|p|p.alpha<0.),t<2. || t==2.5);
            if t==1. { assert!(effects.iter().any(|p|p.y>8. && p.r>0.9)); }
            if t==20. { assert_eq!(n,0); }
        }
    }

    #[test]
    fn vehicle_effects_follow_crashes_and_fade() {
        let mut w = World::new(7);
        for kind in 0..8 {
            let air = matches!(kind,1|2);
            w.wrecks.clear();
            w.wrecks.push(RenderUnit{kind:kind as f32,y:if air {19.62} else {0.},..Default::default()});
            w.match_time = 0.5;
            let n = w.pack_wreck_effects(0,false);
            if kind == 3 { assert_eq!(n,0); continue; }
            assert_eq!(w.render_particles[..n].iter().any(|p|p.alpha<0.),!air);
            w.match_time = if air {2.25} else {0.25};
            let n = w.pack_wreck_effects(0,false);
            assert!(w.render_particles[..n].iter().any(|p|p.alpha<0.));
            assert_eq!(w.pack_wreck_effects(MAX_PARTICLES-1,false),MAX_PARTICLES);
            w.match_time = 10.;
            let n = w.pack_wreck_effects(0,false);
            assert!(n>0 && w.render_particles[..n].iter().all(|p|p.size<0. && p.y.is_finite()));
            w.match_time = 22.;
            assert_eq!(w.pack_wreck_effects(0,false),0);
        }
    }

    #[test]
    fn smoke_rises_then_only_mist_remains() {
        let mut w=World::new(7);
        let y=terrain_height(0.,0.);
        w.artillery_impact(0.,y,0.);
        assert_eq!(w.pack_impact_clouds(0,false),0);
        assert_eq!(w.visible_impacts.len(),1);
        w.tick=60;
        let n=w.pack_impact_clouds(0,false);
        assert!(n>0);
        assert!(w.render_particles[..n].iter().all(|p|p.alpha>0. && p.size<0.));
        let first=w.render_particles[0].y;
        w.tick=240;
        let n=w.pack_impact_clouds(0,false);
        assert!(w.visible_impacts.is_empty());
        let later=w.render_particles[..n].iter().find(|p|p.alpha>0.).unwrap();
        assert!(later.y>first);
        assert!(w.render_particles[..n].iter().any(|p|p.alpha<0.));
        assert_eq!(w.pack_impact_clouds(MAX_PARTICLES-1,false),MAX_PARTICLES);
        w.tick=840;
        let n=w.pack_impact_clouds(0,false);
        assert!(n>0);
        assert!(w.render_particles[..n].iter().all(|p|p.alpha<0. && p.y-terrain_height(p.x,p.z)<3.));
        w.tick=1440;
        assert_eq!(w.pack_impact_clouds(0,false),0);
        assert_eq!(w.craters.len(),1);
        w.artillery_impact(0.,y,0.);
        w.reset_in_place(99);
        assert!(w.impact_clouds.is_empty());
    }
}
