// A commander owns a pool of units for this decision. Keep the assignment
// separate from the route: offsets and detours need not be inside the zone.
use crate::math::clamp_world;
use crate::state::*;

pub(crate) struct Pool {
    ids: [usize; MAX_UNITS],
    len: usize,
}

impl Pool {
    pub fn new() -> Self {
        Self { ids: [0; MAX_UNITS], len: 0 }
    }

    pub fn add(&mut self, i: usize) {
        self.ids[self.len] = i;
        self.len += 1;
    }

    pub fn dispatch(
        &mut self,
        world: &mut World,
        ranked: &[usize; NUM_ZONES],
        weights: &[f32; NUM_ZONES],
        shift: f32,
    ) {
        if self.len == 0 { return; }
        let mut open = quotas(self.len, ranked, weights);
        let mut remaining = self.len;

        // Preserve existing assignments up to each quota. When a quota shrinks,
        // retain units closest to their destination and release the surplus.
        for &z in ranked {
            while open[z] > 0 {
                let ids = &self.ids[..remaining];
                let Some(pos) = closest(world, ids, z, true) else { break };
                remaining -= 1;
                self.ids.swap(pos, remaining);
                open[z] -= 1;
            }
        }
        for &z in ranked {
            for _ in 0..open[z] {
                let pos = closest(world, &self.ids[..remaining], z, false).unwrap();
                let i = self.ids[pos];
                remaining -= 1;
                self.ids.swap(pos, remaining);
                let carrier = world.units.kind[i].is_transport();
                let spread = if carrier { 18. } else if world.units.kind[i] == UnitKind::AttackHeli { 36. } else { 24. };
                let shift = if carrier { 0. } else { shift };
                world.zone_assignment[i] = z as u8;
                world.units.order[i] = if carrier { OrderKind::UnloadAt } else { OrderKind::AttackMove };
                world.units.target_id[i] = -1;
                world.units.order_x[i] = clamp_world(world.zones[z].x + shift + world.rng.range(-spread, spread));
                world.units.order_z[i] = clamp_world(world.zones[z].z + world.rng.range(-spread, spread));
                world.routes[i] = Default::default();
            }
        }
        debug_assert_eq!(remaining, 0);
    }
}

// Sainte-Laguë apportionment. Work in whole units even for small pools.
// Ranked order breaks ties deterministically, including seat preferences.
fn quotas(n: usize, ranked: &[usize; NUM_ZONES], weights: &[f32; NUM_ZONES]) -> [usize; NUM_ZONES] {
    let mut counts = [0; NUM_ZONES];
    for _ in 0..n {
        let mut best = ranked[0];
        for &z in &ranked[1..] {
            if weights[z] * (2 * counts[best] + 1) as f32 > weights[best] * (2 * counts[z] + 1) as f32 {
                best = z;
            }
        }
        counts[best] += 1;
    }
    counts
}

fn closest(world: &World, ids: &[usize], z: usize, retain: bool) -> Option<usize> {
    let mut best = None;
    let mut distance = f32::INFINITY;
    for (pos, &i) in ids.iter().enumerate() {
        if retain && (world.zone_assignment[i] as usize != z ||
            (world.units.kind[i].is_transport() && world.units.order[i]!=OrderKind::UnloadAt)) { continue; }
        let d = (world.units.x[i] - world.zones[z].x).powi(2) + (world.units.z[i] - world.zones[z].z).powi(2);
        if d < distance {
            best = Some(pos);
            distance = d;
        }
    }
    best
}

impl World {
    // Count direct orders, including units holding their assigned point.
    // Independent pilots, explicit scripts, passengers and manual commands
    // are outside the commander's allocation.
    pub fn assigned_zone(&self, i: usize) -> Option<usize> {
        let z = *self.zone_assignment.get(i)? as usize;
        if z >= NUM_ZONES || !self.units.alive[i] || self.manual_path[i]
            || self.units.embarked_in[i] >= 0 || self.controller_override(i).is_some()
            || !matches!(self.units.order[i], OrderKind::AttackMove | OrderKind::UnloadAt | OrderKind::Idle)
        {
            return None;
        }
        let f = self.units.faction[i] as usize;
        let seat = self.unit_seat[i];
        let kind = self.units.kind[i];
        if self.seat_mode(f, seat) == 0 || self.orders_log[f + 2 * seat][0][0] == 0.
            || (f == FACTION_BLUE as usize && self.heli_nn_enabled && kind == self.pilot_kind)
            || (kind.is_transport() && self.units.order[i] != OrderKind::UnloadAt)
        {
            return None;
        }
        if let Some(teams) = &self.matchup {
            if teams[f].scripted[kind as usize] || teams[f].pilots[kind as usize].is_some() {
                return None;
            }
        }
        Some(z)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn balanced_and_concentrated_allocations() {
        let order = std::array::from_fn(|i| NUM_ZONES - 1 - i);
        assert_eq!(quotas(NUM_ZONES, &order, &[1.; NUM_ZONES]), [1; NUM_ZONES]);
        assert_eq!(quotas(2, &order, &[1.; NUM_ZONES])[order[1]], 1);
        let mut weights = [1.; NUM_ZONES];
        weights[NUM_ZONES - 1] = 30.;
        assert_eq!(quotas(6, &order, &weights)[NUM_ZONES - 1], 6);
        for n in 0..=MAX_UNITS_PER_FACTION {
            assert_eq!(quotas(n, &order, &weights).iter().sum::<usize>(), n);
        }
    }
}
