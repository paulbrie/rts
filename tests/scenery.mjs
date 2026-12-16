import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildBuildingMesh,buildEnvironmentPropsMesh} from '../web/src/meshes.js';
import {buildingStyle,neighborhoods} from '../web/src/buildings.js';
import {CITY_X,CITY_Z,STREET_HALF,onPavement} from '../web/src/city.js';
import {treeStyle} from '../web/src/trees.js';
import {unitRanges,drawRanges} from '../web/src/range-rings.js';
import {mat4Identity} from '../web/src/math.js';

const ex=new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../web/sim.wasm',import.meta.url)))).exports;
const sim={exports:ex,terrainHeight:ex.sim_terrain_height};
function generate(seed){
  ex.sim_init(seed);
  const count=ex.sim_obstacles_len();
  const data=new Float32Array(ex.memory.buffer,ex.sim_obstacles_ptr(),count*8);
  const all=Array.from({length:count},(_,i)=>data.slice(i*8,i*8+8));
  const lots=all.filter(d=>d[5]===4);
  const trees=all.filter(d=>d[5]===0);
  assert.equal(lots.length,100);
  const lanes=new Float32Array(ex.memory.buffer,ex.sim_lanes_ptr(),ex.sim_lanes_len()*4);
  const blocks=neighborhoods({count,data,lanes});
  assert.equal(lanes.length,48);
  assert.ok(blocks.lots.every(lot=>lot.front));
  assert.equal(blocks.paths.length,212);
  const [bx,,bz,radius]=new Float32Array(ex.memory.buffer,ex.sim_render_zones_ptr()+8*4,4);
  const city=lots.filter(([x,,z])=>Math.hypot(x-bx,z-bz)<radius);
  assert.equal(city.length,16);
  for(const side of [-1,1]){
    assert.equal(city.filter(([x,,z])=>Math.abs(z-side*CITY_Z)<=17).length,8);
    assert.ok(blocks.paths.some(([x,z,sx,sz])=>x===0&&z===side*CITY_Z&&sx===CITY_X&&sz===STREET_HALF));
  }
  for(const [x,,z,r] of all){
    if(Math.abs(x)>CITY_X+STREET_HALF+r||Math.abs(z)>CITY_Z+STREET_HALF+r)continue;
    assert.ok(Math.min(Math.abs(x),Math.abs(Math.abs(x)-CITY_X),Math.abs(Math.abs(z)-CITY_Z))>=STREET_HALF+r);
    assert.ok(Math.abs(z-Math.sin(x*.0085)*28)>4.25+r);
  }
  for(const x of [-CITY_X,0,CITY_X]){
    for(let z=-CITY_Z;z<=CITY_Z;z++)assert.ok(onPavement(x,z));
  }
  let grouped=0;
  for(let j=0;j<lanes.length;j+=4){
    const [x,z,sx,sz]=lanes.slice(j,j+4);
    const row=lots.filter(([a,,b])=>sx>sz?Math.abs(x-a)<=sx&&Math.abs(z-b)<=17:
      Math.abs(x-a)<=17&&Math.abs(z-b)<=sz);
    assert.ok(row.length>=6&&row.length<=10);
    assert.equal(row.filter(([a,,b])=>sx>sz?b<z:a<x).length,row.length/2);
    assert(!all.some(([a,,b,r])=>Math.abs(a-x)<sx+r&&Math.abs(b-z)<sz+r));
    grouped+=row.length;
  }
  assert.equal(grouped,lots.length);
  for(const [x,,z,,height] of lots){
    assert.ok(lots.some(([a,,b,,h])=>a===-x&&b===-z&&h===height));
  }
  assert.equal(new Set(trees.map(([x,,z],i)=>treeStyle(x,z,i).id)).size,100);
  assert.equal(new Set(lots.map(([x,,z,,h,,,s])=>JSON.stringify(buildingStyle(x,z,h,s)))).size,100);
  for(const lot of lots){
    assert(!all.some(o=>lot!==o&&Math.hypot(o[0]-lot[0],o[2]-lot[2])<o[3]+lot[3]));
  }
  return {lots,trees};
}
const map=generate(123);
assert.notDeepEqual(generate(127),map);
assert.deepEqual(generate(123),map);
for(let i=1;i<=49;i+=2)generate(i);
for(const t of map.trees.slice(0,100)){
  const mesh=buildEnvironmentPropsMesh(()=>0,{count:1,data:t});
  assert.ok(mesh.vertices.every(Number.isFinite));
}
const [x,y,z,,height,,,scale]=map.lots[0];
const stages=new Set();
for(let stage=0;stage<=10;stage++){
  const mesh=buildBuildingMesh([{x,y,z,height,scale,stage}]);
  assert.ok(mesh.vertices.length>0&&mesh.vertices.every(Number.isFinite));
  stages.add(createHash('sha256').update(mesh.vertices).digest('hex'));
}
assert.equal(stages.size,11);
assert.deepEqual(unitRanges(sim,0).map(r=>r.radius),[215,190]);
assert.equal(unitRanges(sim,4)[1].radius,0);
assert.equal(unitRanges(sim,5)[1].radius,295);
ex.sim_setting(0,8,251);
assert.equal(unitRanges(sim,0)[1].radius,251);
const vp=mat4Identity();vp[0]=vp[5]=.001;vp[10]=.0008;vp[14]=.5;
const colors=[];
const ctx={save(){},restore(){},beginPath(){},lineTo(){},moveTo(){},setLineDash(){},stroke(){colors.push(this.strokeStyle);}};
drawRanges(ctx,sim,0,0,0,vp,800,600);
assert.deepEqual([colors[1],colors[3]],['#62e4ff','#ffbf59']);
console.log('Bravo city, connected streets, seeded scenery, unique lots, 100 tree variants, 10 damage stages and selection radii passed.');
