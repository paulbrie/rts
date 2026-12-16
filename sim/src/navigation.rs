// Static 4 m clearance grid shared by all units. Routes run backwards from
// destination to start, so an agent can pop waypoints without shifting memory.
use crate::obstacles::Obstacle;
use std::{cmp::Reverse, collections::BinaryHeap};

const N: usize = (2. * EDGE / STEP) as usize + 1;
const SIZE: usize = N*N;
const STEP: f32 = 4.;
const EDGE: f32 = crate::math::MAP_HALF - 28.;
type Point = (f32,f32);

fn cell((x,z):Point) -> usize {
    let axis = |v:f32| ((v.clamp(-EDGE,EDGE)+EDGE)/STEP).round() as usize;
    axis(z)*N+axis(x)
}
fn point(i:usize)->Point { ((i%N) as f32*STEP-EDGE,(i/N) as f32*STEP-EDGE) }
fn distance(a:usize,b:usize)->usize {
    let dx=(a%N).abs_diff(b%N);
    let dz=(a/N).abs_diff(b/N);
    10*dx.max(dz)+4*dx.min(dz)
}

#[derive(Default)]
pub struct Route {
    goal: Option<usize>,
    exact: Point,
    path: Vec<usize>,
}
pub struct Terrain {
    clearance: Vec<f32>,
    base_clearance: Vec<f32>,
    cost: Vec<usize>,
    parent: Vec<usize>,
    open: BinaryHeap<Reverse<(usize,usize,usize)>>,
}
impl Terrain {
    fn stamp(clearance:&mut [f32],x:f32,z:f32,r:f32){
            let span=r+13.;
            let low=cell((x-span,z-span));
            let high=cell((x+span,z+span));
            for row in low/N..=high/N {
                for col in low%N..=high%N {
                    let i=row*N+col;
                    let (px,pz)=point(i);
                    clearance[i]=clearance[i].min(((px-x).powi(2)+(pz-z).powi(2)).sqrt()-r-2.83);
                }
            }
    }
    pub fn update_scenery(&mut self,objects:&[Obstacle]){
        self.clearance.copy_from_slice(&self.base_clearance);
        for o in objects {Self::stamp(&mut self.clearance,o.x,o.z,o.radius);}
    }
    pub fn new(obstacles:&[Obstacle])->Self {
        let mut clearance=vec![100f32;SIZE];
        // Include the cell half-diagonal so all positions inside an accepted
        // cell clear the obstacle, even at low frame rates.
        for o in obstacles { Self::stamp(&mut clearance,o.x,o.z,o.radius); }
        Self {base_clearance:clearance.clone(),clearance,cost:vec![usize::MAX;SIZE],parent:vec![0;SIZE],open:BinaryHeap::new()}
    }
    pub fn free(&self,p:Point,r:f32)->bool { self.clearance[cell(p)]>=r }
    // Pick a clear approach on the squad's side of the building.
    pub fn entrance(&self, from: Point, house: Point, radius: f32) -> Point {
        let mut best = house;
        let mut cost = f32::INFINITY;
        for dz in -4..=4 {
            for dx in -4..=4 {
                let candidate = (house.0 + dx as f32 * STEP, house.1 + dz as f32 * STEP);
                let p = point(cell(candidate));
                if (p.0-house.0).hypot(p.1-house.1) > 15.0 || !self.free(p,radius) {
                    continue;
                }
                let d = (from.0-p.0).powi(2) + (from.1-p.1).powi(2);
                if d < cost {
                    best = p;
                    cost = d;
                }
            }
        }
        best
    }
    pub fn nearest(&self,p:Point,r:f32)->Point {
        if self.free(p,r) {return p}
        let origin=cell(p);
        for ring in 1..N {
            let mut best=None;
            for y in (origin/N).saturating_sub(ring)..=(origin/N+ring).min(N-1) {
                for x in (origin%N).saturating_sub(ring)..=(origin%N+ring).min(N-1) {
                    let i=y*N+x;
                    if self.clearance[i]>=r {
                        let d=(distance(i,origin),i);
                        if best.is_none_or(|old|d<old){best=Some(d);}
                    }
                }
            }
            if let Some((_,i))=best{return point(i)}
        }
        p
    }
    pub fn can_step(&self,a:Point,b:Point,r:f32)->bool {
        self.free(b,r) && self.free((a.0,b.1),r) && self.free((b.0,a.1),r)
    }
    fn clear_line(&self,a:Point,b:Point,r:f32)->bool {
        let dx=b.0-a.0;
        let dz=b.1-a.1;
        let n=(dx.abs().max(dz.abs())/2.).ceil() as usize;
        let mut prev=a;
        for k in 1..=n {
            let t=k as f32/n as f32;
            let p=(a.0+dx*t,a.1+dz*t);
            if !self.can_step(prev,p,r){return false}
            prev=p;
        }
        true
    }
    fn plan(&mut self,start:usize,end:usize,r:f32,path:&mut Vec<usize>){
        self.cost.fill(usize::MAX);
        self.open.clear();
        self.cost[start]=0;
        self.open.push(Reverse((distance(start,end),0,start)));
        let mut closest=start;
        while let Some(Reverse((_,g,i)))=self.open.pop(){
            if g!=self.cost[i]{continue}
            if distance(i,end)<distance(closest,end){closest=i}
            if i==end {break}
            for row in (i/N).saturating_sub(1)..=(i/N+1).min(N-1) {
                for col in (i%N).saturating_sub(1)..=(i%N+1).min(N-1) {
                    let j=row*N+col;
                    let cost=g+distance(i,j);
                    if cost>=self.cost[j] || self.clearance[j]<r ||
                        self.clearance[row*N+i%N]<r || self.clearance[i/N*N+col]<r {continue}
                    self.cost[j]=cost;
                    self.parent[j]=i;
                    self.open.push(Reverse((cost+distance(j,end),cost,j)));
                }
            }
        }
        while closest!=start {path.push(closest);closest=self.parent[closest];}
    }
    pub fn steer(&mut self,route:&mut Route,pos:Point,target:Point,r:f32)->(Point,bool){
        let goal=cell(target);
        if route.goal!=Some(goal) {
            route.goal=Some(goal);
            route.path.clear();
            route.exact=self.nearest(target,r);
            if !self.clear_line(pos,route.exact,r) {
                let end=cell(route.exact);
                self.plan(cell(pos),end,r,&mut route.path);
                if route.path.first()!=Some(&end) {
                    route.exact=route.path.first().copied().map(point).unwrap_or(pos);
                }
            }
        } else if self.free(target,r) && cell(route.exact)==goal {route.exact=target;}
        while let Some(&i)=route.path.last(){
            let n=route.path.len();
            if cell(pos)==i || (n>1 && self.clear_line(pos,point(route.path[n-2]),r)){
                route.path.pop();
            } else {return (point(i),n>1)}
        }
        (route.exact,false)
    }
}

impl Route {
    pub fn is_empty(&self) -> bool { self.goal.is_none() }
    // Keep turns and the reachable endpoint, dropping collinear grid cells.
    pub fn append_points(&self, out: &mut Vec<f32>) {
        let mut last: Option<Point> = None;
        for (n, &id) in self.path.iter().rev().enumerate() {
            let p = point(id);
            if let Some((x,z)) = last {
                let dir = (p.0-x,p.1-z);
                if n >= 2 {
                    let len = out.len();
                    let prev = (x-out[len-4],z-out[len-3]);
                    if prev.0.signum()==dir.0.signum() && prev.1.signum()==dir.1.signum() && prev.0*dir.1==prev.1*dir.0 { out.truncate(len-2); }
                }
            }
            out.extend([p.0,p.1]);
            last=Some(p);
        }
        if last != Some(self.exact) { out.extend([self.exact.0,self.exact.1]); }
    }
}
