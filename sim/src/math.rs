pub const MAP_KM: usize = if cfg!(feature="large") {3} else if cfg!(feature="medium") {2} else {1};
pub const MAP_HALF: f32 = 500. * MAP_KM as f32;
pub const HQ_X: f32 = MAP_HALF - 115.;
pub const STAGING_X: f32 = 165. * MAP_KM as f32;
pub const OBJECTIVES: [(f32,f32);7] = [
    (-75.,-265.), (0.,0.), (75.,265.),
    (455.,-610.), (-455.,610.), (-705.,-975.), (705.,975.)
];
pub const MAP_SIZE: f32 = MAP_HALF * 2.0;

/// Fast deterministic xorshift64* PRNG (zero allocations, reproducible matches).
#[derive(Clone, Copy)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub const fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed },
        }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_1DD1)
    }

    #[inline]
    pub fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) * (1.0 / 16_777_216.0)
    }

    #[inline]
    pub fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.next_f32()
    }
}

#[inline]
fn hash2(ix: i32, iz: i32) -> f32 {
    let mut n = (ix.wrapping_mul(374_761_393))
        .wrapping_add(iz.wrapping_mul(668_265_263))
        .wrapping_add(1_442_695_041);
    n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
    let u = (n ^ (n >> 16)) as u32;
    (u as f32) * (1.0 / 4_294_967_295.0)
}

/// Smooth 2D value noise in [0, 1].
#[inline]
fn value_noise(x: f32, z: f32) -> f32 {
    let ix = x.floor() as i32;
    let iz = z.floor() as i32;
    let fx = x - ix as f32;
    let fz = z - iz as f32;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uz = fz * fz * (3.0 - 2.0 * fz);

    let a = hash2(ix, iz);
    let b = hash2(ix + 1, iz);
    let c = hash2(ix, iz + 1);
    let d = hash2(ix + 1, iz + 1);
    lerp(lerp(a, b, ux), lerp(c, d, ux), uz)
}

/// 4-octave fractal Brownian motion for natural rolling hills & ridges.
#[inline]
fn fbm(x: f32, z: f32) -> f32 {
    let mut sum = 0.0_f32;
    let mut amp = 0.5;
    let mut freq = 1.0;
    for _ in 0..4 {
        sum += value_noise(x * freq, z * freq) * amp;
        freq *= 2.04;
        amp *= 0.48;
    }
    sum
}

/// Realistic 1 km x 1 km heightfield with sweeping hills, ridgelines and plateaus.
/// Low terrain stays above the dry ground threshold.
/// Zones:
///   Alpha   at ( -75, -265)  North Ridge Overlook
///   Bravo   at (   0,    0)  Central Citadel Hill
///   Charlie at (  75,  265)  South Valley Crossing
#[inline]
pub fn terrain_height(x: f32, z: f32) -> f32 {
    // Broad undulating hills + ridged mountain shoulders
    let base_fbm = fbm(x * 0.0042 + 11.3, z * 0.0042 - 7.1);
    let ridge_raw = 1.0 - (fbm(x * 0.0068 - 4.2, z * 0.0068 + 15.6) * 2.0 - 1.0).abs();
    let ridge = ridge_raw * ridge_raw;
    let detail = (value_noise(x * 0.022, z * 0.022) - 0.5) * 4.5;

    let mut h = (base_fbm - 0.25) * 34.0 + ridge * 24.0 + detail;

    // Prominent flanking hills (NW, NE, SW, SE) for true 3D tactical elevation relief
    let hills = [
        (-210.0_f32, -165.0_f32, 135.0_f32, 26.0_f32),
        (210.0, 165.0, 135.0, 26.0),
        (-195.0, 195.0, 125.0, 22.0),
        (195.0, -195.0, 125.0, 22.0),
        (-25.0, -135.0, 95.0, 14.0),
        (25.0, 135.0, 95.0, 14.0),
    ];
    for (hx, hz, rad, peak) in hills {
        let d = ((x - hx) * (x - hx) + (z - hz) * (z - hz)).sqrt();
        if d < rad {
            let t = smoothstep(rad, 0.0, d);
            h += peak * t * t;
        }
    }

    let d_bravo = (x * x + z * z).sqrt();
    // Zone Bravo: elevated fortified plateau at center (0, 0)
    if d_bravo < 110.0 {
        let t = smoothstep(110.0, 56.0, d_bravo);
        h = lerp(h, 24.0, t);
    }

    // Zone Alpha: north tactical hill (-75, -265)
    let d_alpha = ((x + 75.0).powi(2) + (z + 265.0).powi(2)).sqrt();
    if d_alpha < 105.0 {
        let t = smoothstep(105.0, 54.0, d_alpha);
        h = lerp(h, 29.0, t);
    }

    // Zone Charlie: south lowland strategic hill (75, 265)
    let d_charlie = ((x - 75.0).powi(2) + (z - 265.0).powi(2)).sqrt();
    if d_charlie < 105.0 {
        let t = smoothstep(105.0, 54.0, d_charlie);
        h = lerp(h, 13.5, t);
    }

    // West & East HQ Bases + Forward Staging Flats
    let d_west = ((x + HQ_X).powi(2) + z * z).sqrt();
    if d_west < 115.0 {
        h = lerp(h, 11.0, smoothstep(115.0, 62.0, d_west));
    }
    let d_east = ((x - HQ_X).powi(2) + z * z).sqrt();
    if d_east < 115.0 {
        h = lerp(h, 11.0, smoothstep(115.0, 62.0, d_east));
    }

    // Natural mountain perimeter rim along outer 70m of the map
    let edge = x.abs().max(z.abs());
    if edge > MAP_HALF-75. {
        let rim = smoothstep(MAP_HALF-75., MAP_HALF, edge);
        h += rim * rim * 42.0;
    }

    // Keep the lowland floor and reduce all elevation differences by three.
    1.1 + (h.max(1.1) - 1.1) / 3.0
}

/// Forward slope pitch angle (radians) along a unit's heading yaw so ground vehicles tilt over hills.
#[inline]
pub fn terrain_slope_pitch(x: f32, z: f32, yaw: f32, height: impl Fn(f32,f32)->f32) -> f32 {
    let step = 3.5_f32;
    let fx = yaw.cos() * step;
    let fz = yaw.sin() * step;
    let h_fwd = height(x + fx, z + fz);
    let h_back = height(x - fx, z - fz);
    ((h_fwd - h_back) / (2.0 * step)).atan().clamp(-0.42, 0.42)
}

#[inline]
pub fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
pub fn wrap_angle(mut a: f32) -> f32 {
    const PI: f32 = core::f32::consts::PI;
    const TAU: f32 = core::f32::consts::TAU;
    while a > PI {
        a -= TAU;
    }
    while a < -PI {
        a += TAU;
    }
    a
}

#[inline]
pub fn turn_toward(current: f32, target: f32, max_delta: f32) -> f32 {
    let diff = wrap_angle(target - current);
    if diff.abs() <= max_delta {
        target
    } else {
        wrap_angle(current + diff.signum() * max_delta)
    }
}

#[inline]
pub fn clamp_world(v: f32) -> f32 {
    v.clamp(-MAP_HALF + 28.0, MAP_HALF - 28.0)
}
