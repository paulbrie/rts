import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadSimWasm } from '../web/src/wasm-bridge.js';
import { unitStatus } from '../web/src/unit-status.js';
const bytes=await readFile(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
sim.init(321);
const units=sim.views().units;
const ids=[];
for(let i=0;i<sim.readHud().renderUnitTotal*16;i+=16){
  if(units[i+9]===0)ids.push({id:units[i+12],kind:units[i+8],x:units[i],z:units[i+2]});
}
const air=ids.find(u=>u.kind===1);
const ground=ids.find(u=>u.kind===0);
sim.selectUnit(ground.id);
sim.setPaused(true);
sim.orderMove(310,20);
const path=sim.views().routes;
assert(path.length>7);
assert.equal(path[0],path.length);
assert(path.every(Number.isFinite));
sim.clearSelection();
assert.equal(sim.views().routes.length,path.length);
sim.selectUnit(ground.id);
sim.orderStop();
assert.equal(sim.views().routes.length,0);
sim.selectUnit(air.id);
sim.setPaused(false);
sim.orderMove(air.x+65,air.z);
assert.equal(sim.views().routes.length,7);
for(let i=0;i<100 && sim.views().routes.length;i++)sim.step(8);
assert.equal(sim.views().routes.length,0);
assert.equal(sim.orderFollow(ground.id),1);
assert.equal(sim.readHud().selectedOrder,9);
assert.equal(unitStatus(9<<8),'Follow');
sim.orderStop();
assert.equal(sim.views().routes.length,0);
console.log('Paused route, deselection, stop, arrival and follow passed.');
sim.init(321);
sim.selectUnit(air.id);
sim.orderMove(air.x+44,air.z);
sim.orderMove(air.x+44,air.z+52,false,true);
sim.orderMove(air.x+10,air.z+52,false,true);
assert.equal(sim.views().routes.length,11);
const lengths=new Set();
for(let i=0;i<300;i++){
  sim.step(8);
  const n=sim.views().routes.length;
  lengths.add(n);
  if(!n)break;
}
assert.deepEqual([...lengths],[11,9,7,0]);
sim.orderMove(air.x,air.z);
sim.orderMove(air.x+10,air.z,false,true);
sim.orderMove(air.x+32,air.z);
assert.equal(sim.views().routes.length,7);
sim.orderStop();
assert.equal(sim.views().routes.length,0);
console.log('Queued legs complete in order and replacement clears queue.');
// Auto-AI normally sends the truck to a staging position on its first update.
const truck=ids.find(u=>u.kind===4);
sim.init(321);
sim.setAiBlue(true);
sim.selectUnit(truck.id);
sim.orderMove(120,120);
sim.orderMove(180,220,false,true);
for(let n=0;n<16;n++)sim.step(8);
assert.equal(sim.readHud().selectedOrder,1);
assert.deepEqual([...sim.views().routes.slice(-2)],[180,220]);
console.log('Manual queue remains in control during Auto-AI updates.');

sim.init(321);
sim.setAiBlue(true);
sim.setFogEnabled(false);
for(let t=0;t<5;t++)sim.step(8);
assert.equal(sim.views().routes.length,0);
sim.exports.sim_show_routes(1);
function routingSides(){
  const {units,routes}=sim.views();
  const visible=new Map();
  for(let o=0;o<sim.readHud().renderUnitTotal*16;o+=16)visible.set(units[o+12],units[o+9]);
  const sides=new Set();
  for(let i=0;i<routes.length;i+=routes[i]){
    assert(routes[i]>=7 && i+routes[i]<=routes.length);
    assert(visible.has(routes[i+1]));
    sides.add(visible.get(routes[i+1]));
  }
  return [...sides].sort();
}
assert.deepEqual(routingSides(),[0,1]);
sim.setFogEnabled(true);
assert.deepEqual(routingSides(),[0]);
sim.exports.sim_show_routes(0);
assert.equal(sim.views().routes.length,0);
console.log('Both teams’ routes, fog visibility and toggle passed.');
