import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm,UNIT_NAMES} from '../web/src/wasm-bridge.js';
import {applyMatchup,resolveMatchup} from '../web/src/matchup.js';
import {records} from '../web/src/unit-roster.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const preset=process.argv[2]?JSON.parse(readFileSync(process.argv[2])).preset:undefined;
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'),preset);
const ex=sim.exports;
ex.sim_setting(7,19,0);
ex.sim_setting(7,2,600);
// Deliberately prefer artillery and support over every other category.
const weights=Array(284).fill(0);
weights[283]=4;
weights[281]=3;
const library=[{mode:'commander',weights,id:1,version:1,hidden:8,generation:0}];
for(const neuralSide of [0,1]){
  sim.init(2077718281);
  sim.setAiBlue(true);
  applyMatchup(sim,resolveMatchup([0,1].map(side=>side===neuralSide?{commander:1}:{}),library));
  for(let i=0;i<60;i++)sim.step(8);
  const all=Array.from({length:ex.sim_records_len()},(_,i)=>records(sim)(i));
  for(const side of [0,1]){
    const kinds=all.filter(u=>u.side===side).map(u=>u.kind);
    console.log(side===neuralSide?'Network':'Script',kinds.map(k=>UNIT_NAMES[k]));
    // A squad and its bundled carrier share one commander decision.
    assert.deepEqual(kinds.slice(0,2),[3,7]);
    const buys=kinds.filter((kind,i)=>kind!==7||kinds[i-1]!==3);
    assert.ok(buys.length>=4);
    assert.ok(buys.slice(0,3).every(k=>k===0||k===3));
    assert.equal(new Set(buys.slice(0,3)).size,2);
    for(const k of [4,6])assert.ok(kinds.filter(id=>id===k).length<=1);
    if(side===neuralSide)assert.equal(buys[3],6);
  }
}
sim.init(83);
assert.ok(sim.produce(6)>=0);
console.log('Manual purchase unaffected.');
