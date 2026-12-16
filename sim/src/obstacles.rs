use crate::math::{terrain_height, MAP_KM, MAP_HALF, HQ_X, STAGING_X, OBJECTIVES};
use crate::state::NUM_ZONES;

pub const MAX_OBSTACLES: usize = 640 * MAP_KM;

/// Obstacle kinds rendered identically by WebGPU `meshes.js` from Rust linear memory!
/// 0 = pine tree, 1 = hillside boulder, 2 = HQ bunker, 3 = HQ hangar, 4 = occupiable house
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Obstacle {
    pub x: f32,
    pub y: f32,      // ground elevation at (x, z)
    pub z: f32,
    pub radius: f32, // collision radius in XZ
    pub height: f32, // vertical height above `y`
    pub kind: f32,   // 0=tree, 1=boulder, 2=bunker, 3=hangar, 4=house
    pub faction: f32,// 0=blue, 1=red, -1=neutral
    pub scale: f32,  // visual scale
}

impl Obstacle {
    pub fn standing_height(self,stage:u8)->f32 {
        // Roof loss followed by falling walls. Keep in sync with buildings.js.
        self.height * [1.,1.,1.,0.94,0.88,0.81,0.72,0.57,0.42,0.25,0.][stage as usize]
    }
}

/// The HQ footprints are the only fixed navigation obstacles across map seeds.
pub fn generate_map_obstacles() -> (Box<[Obstacle]>, usize) {
    let mut list = vec![Obstacle::default(); MAX_OBSTACLES].into_boxed_slice();
    let mut len = 0usize;

    let mut push = |obs: Obstacle| {
        if len < MAX_OBSTACLES {
            list[len] = obs;
            len += 1;
        }
    };

    // West (Blue) & East (Red) HQ Command Bunkers & Flanking Hangars
    for (hx, fac) in [(-HQ_X-10., 0.0_f32), (HQ_X+10., 1.0_f32)] {
        let gy = terrain_height(hx, 0.0);
        push(Obstacle {
            x: hx,
            y: gy,
            z: 0.0,
            radius: 15.0,
            height: 12.0,
            kind: 2.0,
            faction: fac,
            scale: 1.0,
        });
        for hz in [-38.0_f32, 38.0_f32] {
            let hy = terrain_height(hx, hz);
            push(Obstacle {
                x: hx,
                y: hy,
                z: hz,
                radius: 10.5,
                height: 9.0,
                kind: 3.0,
                faction: fac,
                scale: 1.0,
            });
        }
    }

    (list, len)
}

// Centre and axis-aligned half extents of each residential lane, in metres.
pub type Lanes = [[f32;4];12];

// Bravo's two residential streets join three north-south streets and the
// highway. The renderer uses the same dimensions in city.js.
pub const CITY_X: f32 = 52.;
pub const CITY_Z: f32 = 40.;
pub const STREET_HALF: f32 = 4.;

#[inline]
pub fn on_city_street(x:f32,z:f32)->bool {
    let (x,z)=(x.abs(),z.abs());
    x<=CITY_X+STREET_HALF && z<=CITY_Z+STREET_HALF &&
        (x<=STREET_HALF || x>=CITY_X-STREET_HALF || z>=CITY_Z-STREET_HALF)
}

fn neighborhoods(seed:u64, list:&mut [Obstacle], mut len:usize)->(Lanes,usize) {
    let mut rng=crate::math::Rng::new(seed ^ 0x67da_c038_01c5_e985);
    let mut lanes=Lanes::default();
    // One complete block in each sector, reflected through the map centre.
    // Reserve the second pair for the city before scattering scenery.
    const CITY:usize=1;
    let sectors=[
        (93.,70.,3), (0.,CITY_Z,4), (282.,150.,4),
        (-112.,296.,4), (-302.,335.,5), (290.,338.,5),
    ];
    for (i,(cx,cz,n)) in sectors.into_iter().enumerate() {
        let vertical=i!=0 && i!=CITY && rng.next_f32()<0.5;
        let pitch=rng.range(21.,24.);
        let extent=if i==0 {45.} else {(n-1) as f32*pitch*0.5+13.};
        let (sx,sz)=if vertical {(4.,extent)} else {(extent,4.)};
        let mut lots=[(0.,0.);10];
        let mut best=f32::MAX;
        for _ in 0..12 {
            if i==CITY {
                // Leave continuous clear corridors even on the 4 m navigation
                // grid. Both rows and their mirrors fit inside Bravo's ring.
                lots[..8].copy_from_slice(&[
                    (-30.,25.),(-16.,25.),(16.,25.),(30.,25.),
                    (-28.,55.),(-14.,55.),(14.,55.),(28.,55.),
                ]);
                lanes[2*i]=[cx,cz,CITY_X,STREET_HALF];
                lanes[2*i+1]=[cx,-cz,CITY_X,STREET_HALF];
                break;
            }
            let (x,z)=if i==0 {(cx,cz)} else {(cx+rng.range(-36.,36.),cz+rng.range(-30.,30.))};
            let mut trial=[(0.,0.);10];
            for (k,lot) in trial[..2*n].iter_mut().enumerate(){
                let row=if k<n {-1.} else {1.};
                let along=((k%n) as f32-(n-1) as f32*0.5)*pitch+row*2.;
                let offset=row*rng.range(14.5,16.);
                *lot=if vertical {(x+offset,z+along)} else {(x+along,z+offset)};
            }
            if i==0 {
                // Keep the original corner house and a small open square opposite it.
                trial[..6].copy_from_slice(&[(125.,55.),(85.,55.),(61.,55.),(125.,85.),(101.,85.),(77.,85.)]);
            }
            // If one site is too steep, relocate both rows together. Keep
            // the gentlest whole block even if no attempt is perfectly flat.
            let mut slope=0_f32;
            for &(px,pz) in &trial[..2*n] {
                for sign in [-1.,1.] {
                    let (a,b)=(px*sign,pz*sign);
                    let h=terrain_height(a,b);
                    for (dx,dz) in [(-5.,-4.),(-5.,4.),(5.,-4.),(5.,4.)] {
                        slope=slope.max((terrain_height(a+dx,b+dz)-h).abs());
                    }
                }
                if slope>=best {break;}
            }
            if slope<best {
                best=slope;
                lots=trial;
                lanes[2*i]=[x,z,sx,sz];
                lanes[2*i+1]=[-x,-z,sx,sz];
            }
            if i==0 || best<1.25 {break;}
        }
        for &(x,z) in &lots[..2*n] {
            let floors=if i==CITY {2.+(rng.next_f32()*3.).floor()} else {1.+(rng.next_f32()*4.).floor()};
            let height=floors*3.+rng.range(1.35,2.6);
            let scale=match i {0=>1., CITY=>rng.range(0.74,0.82), _=>rng.range(0.72,1.)};
            for sign in [-1.,1.] {
                let (x,z)=(x*sign,z*sign);
                list[len]=Obstacle{x,z,y:terrain_height(x,z),radius:7.5*scale,
                    height,kind:4.,faction:-1.,scale};
                len+=1;
            }
        }
    }
    (lanes,len)
}

// Reserve the front yards as well as the street itself.
fn in_block(lanes:&Lanes,x:f32,z:f32)->bool {
    lanes.iter().any(|&[cx,cz,sx,sz]| {
        let (a,b)=if sx>sz {(sx+11.,32.)} else {(32.,sz+11.)};
        (x-cx).abs()<a && (z-cz).abs()<b
    })
}

fn scatter_scenery(list:&mut [Obstacle], mut len:usize, lanes:&Lanes)->usize {
    let mut push=|obs| {list[len]=obs;len+=1;};
    // Deterministic forest trees & rocky hillside boulders
    let mut seed: u32 = 4242;
    let mut rand = || -> f32 {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed as f32) / 4_294_967_296.0
    };

    let clear_zones: [(f32, f32, f32); 7] = [
        (-75.0, -265.0, 68.0),
        (0.0, 0.0, 74.0),
        (75.0, 265.0, 68.0),
        (-HQ_X, 0.0, 88.0),
        (HQ_X, 0.0, 88.0),
        (-STAGING_X, 0.0, 58.0),
        (STAGING_X, 0.0, 58.0),
    ];

    for _ in 0..360*MAP_KM {
        let x = (rand() * 2.0 - 1.0) * (MAP_HALF-45.);
        let z = (rand() * 2.0 - 1.0) * (MAP_HALF-45.);
        let y = terrain_height(x, z);
        if y < 1.5 {
            continue;
        }
        let mut blocked = OBJECTIVES[3..NUM_ZONES].iter().any(|&(a,b)|(x-a).hypot(z-b)<68.);
        for (zx, zz, zr) in clear_zones {
            if ((x - zx).powi(2) + (z - zz).powi(2)).sqrt() < zr {
                blocked = true;
                break;
            }
        }
        let road_z = (x * 0.0085).sin() * 28.0;
        let near_house = in_block(lanes,x,z);
        if blocked || (z - road_z).abs() < 18.0 {
            continue;
        }

        if rand() < 0.74 && y < 44.0 {
            // Conifer pine tree
            let s = 1.6 + rand() * 1.4;
            if near_house { continue; }
            push(Obstacle {
                x,
                y,
                z,
                radius: 2.1 * s,
                height: 9.8 * s,
                kind: 0.0,
                faction: -1.0,
                scale: s,
            });
        } else {
            // Craggy rocky boulder outcrop
            let s = 2.4 + rand() * 3.8;
            if near_house { continue; }
            push(Obstacle {
                x,
                y,
                z,
                radius: 1.45 * s,
                height: 1.75 * s,
                kind: 1.0,
                faction: -1.0,
                scale: s,
            });
        }
    }

    len
}

// Forest circles are traversable. Only the individual trees use obstacle clearance.
pub const FOREST_COUNT: usize = 8*MAP_KM;
pub type Forests = [[f32;3];FOREST_COUNT];

pub fn populate_map(seed:u64, obstacles:&mut [Obstacle], base:usize) -> (Forests,Lanes,usize) {
    let (lanes,start)=neighborhoods(seed,obstacles,base);
    let mut len=scatter_scenery(obstacles,start,&lanes);
    let mut rng=crate::math::Rng::new(seed ^ 0x91bd_4d31_a3a7_8105);
    let mut zones=[[0.;3];FOREST_COUNT];
    for (i,zone) in zones.iter_mut().enumerate() {
        // Separate sectors keep approaches to roads, bases and objectives open.
        let col=(i%4) as f32;
        let side=if i%8<4 {-1.} else {1.};
        let radius=rng.range(53.,69.);
        let mut best=-1;
        for _ in 0..48 {
            let x=(-330.+col*220.)*MAP_KM as f32+rng.range(-38.,38.);
            let z=side*(rng.range(145.,387.)+500.*(i/8) as f32);
            if OBJECTIVES[..NUM_ZONES].iter().any(|&(a,b)|(x-a).hypot(z-b)<radius+70.) { continue; }
            let dry=[(0.,0.),(0.7,0.),(-0.7,0.),(0.,0.7),(0.,-0.7)].iter()
                .filter(|&&(dx,dz)|terrain_height(x+dx*radius,z+dz*radius)>1.).count() as i32;
            if dry>best { best=dry; *zone=[x,z,radius]; }
            if dry==5 {break;}
        }
        if best<0 { *zone=[(-330.+col*220.)*MAP_KM as f32,side*(382.+500.*(i/8) as f32),radius]; }
        let [cx,cz,r]=*zone;
        let mut planted=0;
        for _ in 0..120 {
            if planted>=16 || len>=obstacles.len(){break;}
            let x=cx+rng.range(-r,r);
            let z=cz+rng.range(-r,r);
            let d=(x-cx).hypot(z-cz);
            if d>r-4. || d<13. || in_block(&lanes,x,z) || terrain_height(x,z)<1. {continue;}
            if obstacles[..len].iter().any(|o| (x-o.x).powi(2)+(z-o.z).powi(2)<(o.radius+16.).powi(2)) {continue;}
            let s=rng.range(1.05,2.0);
            obstacles[len]=Obstacle {x,z,y:terrain_height(x,z),radius:2.1*s,height:9.8*s,
                kind:0.,faction:-1.,scale:s};
            len+=1;
            planted+=1;
        }
    }
    // The tree ordinal also selects a crown profile in trees.js. Use a
    // separate stream so changing canopies never moves any map objects.
    let mut growth=crate::math::Rng::new(seed ^ 0x91f3_a547_de58_c233);
    for (i,tree) in obstacles[..len].iter_mut().filter(|o|o.kind==0.).enumerate() {
        let profile=(i*37+13)%100;
        let factor=[1.,0.86,0.75,0.91,1.08,0.65,0.59,0.79,0.71,0.88][profile/10];
        tree.height=tree.scale*9.8*factor*growth.range(0.88,1.09);
    }
    (zones,lanes,len)
}
