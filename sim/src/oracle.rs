// Read-only team observations. A slot can have only one opponent during a
// deployment. Reset its flag on spawn, without forgetting earlier sightings.
use crate::state::{UnitKind, Units, MAX_UNITS, NUM_UNIT_KINDS};

pub struct Observations {
    pub seen: [bool; MAX_UNITS],
    counts: [[u32; NUM_UNIT_KINDS]; 2],
}

impl Default for Observations {
    fn default() -> Self {
        Self { seen: [false; MAX_UNITS], counts: Default::default() }
    }
}

impl Observations {
    pub fn observe(&mut self, units: &Units, spotted: &[[bool; MAX_UNITS]; 2]) {
        for i in 0..MAX_UNITS {
            if !units.alive[i] || self.seen[i] || units.embarked_in[i] >= 0 { continue; }
            let observer = 1 - units.faction[i] as usize;
            if spotted[observer][i] {
                self.seen[i] = true;
                self.counts[observer][units.kind[i] as usize] += 1;
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_oracle_counts() -> *const u32 {
    crate::world_mut().oracle.counts.as_ptr().cast()
}

// Only the isolated Oracle worker uses these scenarios. Ten categorical slots
// per team, packed in three bits each. No controller receives the labels.
#[no_mangle]
pub extern "C" fn worker_oracle_begin(seed: u32, blue: u32, red: u32) {
    let w = &mut crate::worker_mut().world;
    crate::state::sim_setting(7, 19, 0.);
    w.reset_evaluation(seed as u64);
    w.ai_blue_enabled = true;
    for (side, roster) in [blue, red].into_iter().enumerate() {
        let sign = if side == 0 { -1. } else { 1. };
        for i in 0..10 {
            let kind = UnitKind::from_u8(((roster >> (3*i)) & 7) as u8).unwrap();
            let x = sign * (135. + (i%2) as f32 * 36. + w.rng.range(-12.,12.));
            let z = (i/2) as f32 * 42. - 84. + w.rng.range(-10.,10.);
            w.spawn_unit(kind, side as u8, x, z);
        }
    }
    w.update_fog_of_war(false);
}

#[no_mangle]
pub extern "C" fn worker_oracle_sample(seconds: u32) -> *const u32 {
    let w = &mut crate::worker_mut().world;
    let end = seconds.min(180)*60;
    while w.tick < end && w.winner < 0 {
        // Keep the labelled roster fixed even if a unit is bought back.
        w.requisition = [0.; 2];
        w.step_headless();
    }
    if w.tick < end { return core::ptr::null(); }
    w.oracle.counts.as_ptr().cast()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::World;

    #[test]
    fn memory_is_team_specific_and_counts_each_spawn_once() {
        let mut w = World::new(91);
        w.units.alive.fill(false);
        w.oracle = Default::default();
        w.fog_enabled = false;
        let a = w.spawn_unit(UnitKind::Tank, 0, -350., 0.).unwrap();
        let b = w.spawn_unit(UnitKind::Infantry, 1, 350., 0.).unwrap();
        w.update_fog_of_war(false);
        assert_eq!(w.oracle.counts, [[0;8];2]);
        w.spotted_by[1][a] = true;
        w.spotted_by[0][b] = true;
        w.units.embarked_in[b] = 7;
        for _ in 0..3 { w.oracle.observe(&w.units, &w.spotted_by); }
        assert_eq!(w.oracle.counts[1][0], 1);
        assert_eq!(w.oracle.counts[0], [0;8]);
        w.units.alive[a] = false;
        assert_eq!(w.spawn_unit(UnitKind::Tank, 0, -350., 0.), Some(a));
        w.update_fog_of_war(false);
        assert_eq!(w.oracle.counts[1][0], 1);
        w.spotted_by[1][a] = true;
        w.oracle.observe(&w.units, &w.spotted_by);
        assert_eq!(w.oracle.counts[1][0], 2);
        w.reset_in_place(91);
        assert_eq!(w.oracle.counts, World::new(91).oracle.counts);
    }
}
