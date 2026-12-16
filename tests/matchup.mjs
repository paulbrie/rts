import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {applyMatchup,resolveMatchup} from '../web/src/matchup.js';
import {createSimulationLog} from '../web/src/simulation-export.js';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const library=['commander','tank','tank','infantry'].map((mode,i)=>{
  const weights=Array(mode==='commander'?276:190).fill(0);
  weights[weights.length-5]=i===1?3:-3;
  return {mode,weights,id:i+1,version:i+1,hidden:8,generation:5};
});
assert.throws(()=>resolveMatchup([{tank:1},{}],library));
function run(draft){
  const teams=resolveMatchup(draft,library);
  sim.init(123);
  sim.setAiBlue(true);
  applyMatchup(sim,teams);
  sim.step(8);
  const sample=createSimulationLog(sim).exportData().samples.at(-1);
  const orders=[[],[]];
  const ex=sim.exports;
  const ptr=ex.sim_diagnostics_ptr();
  const data=new Float32Array(ex.memory.buffer,ptr,4+28*sample.units.length);
  for(let i=4;i<data.length;i+=28){
    orders[data[i+2]].push([data[i+3],data[i+11],data[i+12],data[i+13]]);
  }
  return {orders,controllers:sample.controllers};
}
const scripts=run([{},{}]);
for(const b of [false,true])for(const r of [false,true]){
  const result=run([b?{commander:1}:{},r?{commander:1}:{}]);
  [b,r].forEach((on,f)=>{
    if(on)assert.notDeepEqual(result.orders[f],scripts.orders[f]);
    else {
      // Both teams draw waypoint jitter from a shared RNG.
      const orders = team=>team.filter(o=>o[0]===0).map(o=>o[1]);
      assert.deepEqual(orders(result.orders[f]),orders(scripts.orders[f]));
    }
  });
}
const mixed=[{commander:1,tank:2,infantry:'script'},{tank:3,infantry:4}];
const match=run(mixed);
assert.deepEqual(run(mixed),match);
assert.equal(match.controllers.blue.tank.id,2);
assert.equal(match.controllers.red.tank.id,3);
const swapped=run([{...mixed[0],tank:3},{...mixed[1],tank:2}]);
for(const f of [0,1]){
  const tanks=({orders})=>orders[f].filter(o=>o[0]===0);
  assert.ok(tanks(match).every(o=>o[1]===1),JSON.stringify(tanks(match)));
  assert.notDeepEqual(tanks(match),tanks(swapped));
}
assert.ok(match.orders[0].filter(o=>o[0]===3).every(o=>o[1]===2));
applyMatchup(sim,null);
assert.equal(sim.matchup,null);
console.log('Both teams, all commander combinations, category overrides, restart and export passed.');
