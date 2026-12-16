use crate::math::{terrain_height, MAP_HALF, MAP_SIZE};
use crate::state::*;

pub const FOG_GRID: usize = 64;
pub const FOG_CELLS: usize = FOG_GRID * FOG_GRID;
const CELL_SIZE: f32 = MAP_SIZE / FOG_GRID as f32;

/// Vision range (in meters) per unit category on the 1 km x 1 km battlefield.
#[inline]
pub fn unit_vision_range(kind: UnitKind) -> f32 {
    match kind {
        UnitKind::AttackHeli => 315.0,    // High-altitude thermal/FLIR optics
        UnitKind::TransportHeli => 295.0, // Aerial scout & recon altitude
        UnitKind::AntiAir => 315.0,       // Long-range 360-deg air search radar
        UnitKind::Infantry => 245.0,      // Forward recon spotters for armor & artillery
        UnitKind::Tank => 215.0,          // Direct-fire CITV optics
        UnitKind::SupportVehicle | UnitKind::Stryker => 175.0,
        UnitKind::Artillery => 165.0,     // Short organic sight — needs spotters to shell 430m!
    }
}

/// Eye height above terrain/unit position for 3D Line-of-Sight raymarching.
#[inline]
pub fn unit_eye_height(kind: UnitKind) -> f32 {
    match kind {
        UnitKind::AttackHeli | UnitKind::TransportHeli => 1.5, // already at +28..32m AGL
        UnitKind::AntiAir => 4.6,       // Top radar mast
        UnitKind::Artillery => 4.0,
        UnitKind::SupportVehicle | UnitKind::Stryker => 4.2,
        UnitKind::Tank => 3.4,
        UnitKind::Infantry => 2.5,
    }
}

/// 3D terrain Line-of-Sight check across the hilly 1 km x 1 km heightfield.
/// Returns `true` if no hill ridge blocks the line between (x0, y0, z0) and (x1, y1, z1).
#[inline]
pub fn has_line_of_sight(x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32) -> bool {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let dz = z1 - z0;
    let dist_xz = (dx * dx + dz * dz).sqrt();
    if dist_xz < 24.0 {
        return true;
    }
    let steps = ((dist_xz / 24.0) as usize).clamp(4, 14);
    let inv = 1.0 / (steps as f32);
    for s in 1..steps {
        let t = s as f32 * inv;
        let px = x0 + dx * t;
        let py = y0 + dy * t;
        let pz = z0 + dz * t;
        // Allow small 1.2m grazing clearance over gentle crests
        if terrain_height(px, pz) > py + 1.2 {
            return false;
        }
    }
    true
}

fn sight_range(kind: UnitKind, airborne: bool) -> f32 {
    if kind == UnitKind::AntiAir && !airborne { 175.0 } else { unit_vision_range(kind) }
}

// The visibility grid indexes the map's scenery, independently of the lower
// resolution terrain overlay. Reuse the buckets across training resets.
const SIDE: usize = 32;
const BIN: f32 = MAP_SIZE / SIDE as f32;
type Point = (f32,f32,f32);

#[derive(Clone,Copy)]
struct Blocker {
    x:f32, z:f32, top:f32, width:f32, depth:f32, tree:bool,
}

impl Blocker {
    fn blocks(self, (x,y,z):Point, (tx,ty,tz):Point) -> bool {
        if y.min(ty)>self.top {return false;}
        let (dx,dz)=(tx-x,tz-z);
        let (ox,oz)=(self.x-x,self.z-z);
        let (enter,exit)=if self.tree {
            let len=dx*dx+dz*dz;
            if len<0.0001 {return false;}
            let cross=ox*dz-oz*dx;
            let disc=self.width*self.width*len-cross*cross;
            if disc<=0. {return false;}
            let dot=ox*dx+oz*dz;
            let half=disc.sqrt();
            ((dot-half)/len,(dot+half)/len)
        } else {
            // A garrison can see out of its own building and be seen inside.
            if (ox.abs()<=self.width && oz.abs()<=self.depth) ||
               ((ox-dx).abs()<=self.width && (oz-dz).abs()<=self.depth) {return false;}
            let mut near=0_f32;
            let mut far=1_f32;
            for (offset,d,half) in [(ox,dx,self.width),(oz,dz,self.depth)] {
                if d.abs()<0.0001 {
                    if offset.abs()>half {return false;}
                } else {
                    let a=(offset-half)/d;
                    let b=(offset+half)/d;
                    near=near.max(a.min(b));
                    far=far.min(a.max(b));
                    if near>=far {return false;}
                }
            }
            (near,far)
        };
        if exit<=0. || enter>=1. {return false;}
        let t=if ty>=y {enter.max(0.)} else {exit.min(1.)};
        y+(ty-y)*t<=self.top
    }
}

pub struct Scenery(Vec<Vec<Blocker>>);
impl Scenery {
    pub fn new(objects:&[crate::obstacles::Obstacle])->Self {
        let mut grid=Self(vec![Vec::new();SIDE*SIDE]);
        grid.rebuild(objects);
        grid
    }
    fn bin(v:f32)->usize { (((v+MAP_HALF)/BIN) as usize).min(SIDE-1) }
    pub fn rebuild(&mut self,objects:&[crate::obstacles::Obstacle]){
        self.rebuild_damaged(objects,&[]);
    }
    pub fn rebuild_damaged(&mut self,objects:&[crate::obstacles::Obstacle],stages:&[u8]){
        for bucket in &mut self.0 {bucket.clear();}
        for (i,o) in objects.iter().enumerate() {
            let stage=stages.get(i).copied().unwrap_or(0);
            if stage==10 {continue;}
            let (width,depth)=match o.kind as u8 {
                0=>(o.radius,o.radius),
                2=>(12.,15.),
                3=>(10.,8.),
                4=>(5.5*o.scale,4.5*o.scale),
                _=>continue,
            };
            let item=Blocker{x:o.x,z:o.z,top:o.y+o.standing_height(stage),width,depth,tree:o.kind==0.};
            // Segment midpoint samples are never more than half a bin from
            // any intersection in either horizontal axis.
            let rx=width+BIN*0.5;
            let rz=depth+BIN*0.5;
            for row in Self::bin(o.z-rz)..=Self::bin(o.z+rz) {
                for col in Self::bin(o.x-rx)..=Self::bin(o.x+rx) {
                    self.0[row*SIDE+col].push(item);
                }
            }
        }
    }
    fn clear(&self,a:Point,b:Point)->bool {
        let (dx,dz)=(b.0-a.0,b.2-a.2);
        let n=(dx.abs().max(dz.abs())/BIN).ceil().max(1.) as usize;
        let mut prev=usize::MAX;
        for i in 0..n {
            let t=(i as f32+0.5)/n as f32;
            let idx=Self::bin(a.2+t*dz)*SIDE+Self::bin(a.0+t*dx);
            if idx==prev {continue;}
            if self.0[idx].iter().any(|o|o.blocks(a,b)){return false;}
            prev=idx;
        }
        true
    }
    fn visible(&self,a:Point,b:Point)->bool {
        self.clear(a,b) && has_line_of_sight(a.0,a.1,a.2,b.0,b.1,b.2)
    }
}

impl World {
    /// Recompute per-faction Fog of War grids and exact enemy visibility (`spotted_by[f][u]`).
    /// Runs smoothly with zero heap allocations.
    pub fn update_fog_of_war(&mut self, update_gpu_grid: bool) {
        // 1. Update visual 64x64 Fog of War texture for Blue (player) when rendering
        if update_gpu_grid {
            // Decay currently-visible cells (255) back to explored (112) while keeping unexplored (0) dark
            for cell in self.fog_blue.iter_mut() {
                if *cell > 112 {
                    *cell = 112;
                }
            }

            // Reveal around Blue HQ staging base
            let (hx, hz) = Self::hq_pos(FACTION_BLUE);
            Self::stamp_fog_circle(&self.scenery, &mut self.fog_blue, hx, terrain_height(hx, hz) + 14.0, hz, 165.0);

            // Reveal around Blue-owned capture zones
            for zi in 0..NUM_ZONES {
                if self.zones[zi].owner == FACTION_BLUE as i8 {
                    let z = self.zones[zi];
                    Self::stamp_fog_circle(&self.scenery, &mut self.fog_blue, z.x, z.y + 18.0, z.z, 98.0);
                }
            }

            // Reveal around every alive Blue unit (checking 3D hill LOS for ground units!)
            for u in 0..MAX_UNITS {
                if !self.units.alive[u]
                    || self.units.faction[u] != FACTION_BLUE
                    || self.units.embarked_in[u] >= 0
                {
                    continue;
                }
                let kind = self.units.kind[u];
                let r = sight_range(kind, false);
                let eye_y = self.units.y[u] + unit_eye_height(kind);
                Self::stamp_fog_circle(&self.scenery, &mut self.fog_blue,
                    self.units.x[u],
                    eye_y,
                    self.units.z[u],
                    r,
                );
            }

            // Smooth temporal blend into fog_blue_smooth for crisp, non-popping GPU fog transitions
            for i in 0..FOG_CELLS {
                let target = self.fog_blue[i] as f32;
                let cur = self.fog_blue_smooth[i] as f32;
                let next = cur + (target - cur) * 0.35;
                self.fog_blue_smooth[i] = next.round().clamp(0.0, 255.0) as u8;
            }
        }

        // 2. Symmetrical enemy unit spotting for BOTH Blue (0) and Red (1)
        for f in 0..2 {
            self.spotted_by[f].fill(false);
        }

        for f in 0..2u8 {
            let fi = f as usize;
            let (hx, hz) = Self::hq_pos(f);
            let hq_y = terrain_height(hx, hz) + 14.0;

            for enemy in 0..MAX_UNITS {
                if !self.units.alive[enemy]
                    || self.units.faction[enemy] == f
                    || self.units.embarked_in[enemy] >= 0
                {
                    continue;
                }
                let ex = self.units.x[enemy];
                let ey = self.units.y[enemy] + unit_eye_height(self.units.kind[enemy]);
                let ez = self.units.z[enemy];


                // Spotted by HQ perimeter radar?
                let hdx = ex - hx;
                let hdz = ez - hz;
                if hdx * hdx + hdz * hdz <= 165.0 * 165.0
                    && self.scenery.visible((hx,hq_y,hz),(ex,ey,ez))
                {
                    self.spotted_by[fi][enemy] = true;
                    continue;
                }

                // Spotted by a friendly-owned capture zone pylon?
                let mut seen = false;
                for zi in 0..NUM_ZONES {
                    if self.zones[zi].owner == f as i8 {
                        let z = self.zones[zi];
                        let dx = ex - z.x;
                        let dz = ez - z.z;
                        if dx * dx + dz * dz <= 98.0 * 98.0 && self.scenery.visible((z.x,z.y+18.,z.z),(ex,ey,ez)) {
                            seen = true;
                            break;
                        }
                    }
                }
                if seen {
                    self.spotted_by[fi][enemy] = true;
                    continue;
                }

                // Spotted by any friendly unit within vision range + 3D terrain Line-of-Sight?
                for observer in 0..MAX_UNITS {
                    if !self.units.alive[observer]
                        || self.units.faction[observer] != f
                        || self.units.embarked_in[observer] >= 0
                    {
                        continue;
                    }
                    if self.observes(observer, enemy) {
                        seen = true;
                        break;
                    }
                }
                self.spotted_by[fi][enemy] = seen;
            }
        }
        self.oracle.observe(&self.units, &self.spotted_by);
    }

    // Shared by team spotting and the selected-unit view. No allied reports.
    pub fn observes(&self, observer: usize, other: usize) -> bool {
        let u = &self.units;
        let kind = u.kind[observer];
        let airborne = u.kind[other].is_air();
        let range = sight_range(kind, airborne);
        let dx = u.x[other] - u.x[observer];
        let dz = u.z[other] - u.z[observer];
        dx * dx + dz * dz <= range * range && self.scenery.visible(
            (u.x[observer],u.y[observer]+unit_eye_height(kind),u.z[observer]),
            (u.x[other],u.y[other]+unit_eye_height(u.kind[other]),u.z[other]),
        )
    }

    pub fn update_display_fog(&mut self, observer: Option<usize>) {
        let Some(i) = observer else {
            self.display_fog.copy_from_slice(&self.fog_blue_smooth);
            self.display_origin = None;
            return;
        };
        let kind = self.units.kind[i];
        let origin = (kind, self.units.x[i], self.units.y[i], self.units.z[i]);
        if self.display_origin == Some(origin) { return; }
        self.display_origin = Some(origin);
        self.display_fog.fill(0);
        Self::stamp_fog_circle(&self.scenery, &mut self.display_fog, origin.1,
            origin.2 + unit_eye_height(kind), origin.3, sight_range(kind, false));
    }

    /// Check if `attacker` can directly see `target` (used to enforce strict "auto-fire only if seen").
    #[inline]
    pub fn unit_can_see_target(&self, attacker: usize, target: usize) -> bool {
        let f = self.units.faction[attacker] as usize;
        if !self.spotted_by[f][target] {
            return false;
        }
        let kind = self.units.kind[attacker];
        // Indirect-fire 155mm Artillery can fire over hills at ANY enemy spotted by friendly scouts!
        if kind == UnitKind::Artillery {
            return true;
        }
        let tkind = self.units.kind[target];
        let ax = self.units.x[attacker];
        let ay = self.units.y[attacker] + unit_eye_height(kind);
        let az = self.units.z[attacker];
        let tx = self.units.x[target];
        let ty = self.units.y[target] + unit_eye_height(tkind);
        let tz = self.units.z[target];
        self.scenery.visible((ax,ay,az),(tx,ty,tz))
    }

    fn stamp_fog_circle(scenery:&Scenery, grid: &mut [u8], wx: f32, eye_y: f32, wz: f32, radius: f32) {
        let min_x = (((wx - radius + MAP_HALF) / CELL_SIZE).floor() as i32).clamp(0, (FOG_GRID - 1) as i32) as usize;
        let max_x = (((wx + radius + MAP_HALF) / CELL_SIZE).ceil() as i32).clamp(0, (FOG_GRID - 1) as i32) as usize;
        let min_z = (((wz - radius + MAP_HALF) / CELL_SIZE).floor() as i32).clamp(0, (FOG_GRID - 1) as i32) as usize;
        let max_z = (((wz + radius + MAP_HALF) / CELL_SIZE).ceil() as i32).clamp(0, (FOG_GRID - 1) as i32) as usize;
        let r2 = radius * radius;

        for iz in min_z..=max_z {
            let cz = -MAP_HALF + (iz as f32 + 0.5) * CELL_SIZE;
            let dz = cz - wz;
            for ix in min_x..=max_x {
                let cx = -MAP_HALF + (ix as f32 + 0.5) * CELL_SIZE;
                let dx = cx - wx;
                let d2 = dx * dx + dz * dz;
                if d2 > r2 {
                    continue;
                }
                let idx = iz * FOG_GRID + ix;
                if grid[idx] == 255 {
                    continue;
                }
                let cy=terrain_height(cx,cz)+2.8;
                if !scenery.visible((wx,eye_y,wz),(cx,cy,cz)) {continue;}
                grid[idx] = 255;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::obstacles::Obstacle;

    #[test]
    fn short_paths_and_high_views_respect_scenery() {
        for kind in [0.,2.,3.,4.] {
            let scene=Scenery::new(&[Obstacle{x:0.,z:0.,y:0.,radius:3.,height:9.,kind,scale:1.,..Default::default()}]);
            let d=if kind==2. {16.} else {11.};
            assert!(!scene.clear((-d,2.,0.),(d,2.,0.)));
            assert!(!scene.clear((d,2.,0.),(-d,2.,0.)));
            assert!(scene.clear((-d,15.,0.),(d,15.,0.)));
            assert!(scene.clear((-d,2.,20.),(d,2.,20.)));
            if kind==4. {assert!(scene.clear((0.,2.,0.),(d,2.,0.)));}
        }
    }

    #[test]
    fn team_and_selection_both_lose_sight_behind_trees_and_houses() {
        let mut w=World::new(123);
        w.units.alive.fill(false);
        let a=w.spawn_unit(UnitKind::Infantry,0,-8.,0.).unwrap();
        let b=w.spawn_unit(UnitKind::Infantry,1,8.,0.).unwrap();
        for (i,x) in [(a,-8.),(b,8.)] {
            w.units.x[i]=x;
            w.units.z[i]=7.8125;
            w.units.y[i]=terrain_height(x,7.8125);
        }
        w.units.selected[a]=true;
        for kind in [0.,4.] {
            w.scenery.rebuild(&[Obstacle{x:0.,z:7.8125,y:terrain_height(0.,7.8125),radius:3.,height:15.,kind,scale:1.,..Default::default()}]);
            w.display_origin=None;
            w.update_fog_of_war(true);
            w.pack_render_buffers();
            assert!(!w.observes(a,b) && !w.observes(b,a));
            assert!(!w.spotted_by[0][b] && !w.spotted_by[1][a]);
            assert_eq!(w.hud.render_unit_total,1.);
            assert!(!w.is_pos_visible_to_blue(8.,7.8125));
        }
        w.scenery.rebuild(&[]);
        w.display_origin=None;
        w.update_fog_of_war(true);
        w.pack_render_buffers();
        assert!(w.spotted_by[0][b] && w.observes(a,b));
        assert_eq!(w.hud.render_unit_total,2.);
        assert!(w.is_pos_visible_to_blue(8.,7.8125));
    }
}
