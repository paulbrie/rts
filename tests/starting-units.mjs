import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const ex=sim.exports;
assert.equal(sim.preset.data[7].startingUnits,14);
for (const count of [14,6,0]){
  ex.sim_setting(7,19,count);
  ex.sim_setting(7,2,420);
  sim.init(97);
  assert.equal(ex.sim_records_len(),count*2);
  assert.equal(sim.readHud().reqBlue,420);
  assert.equal(sim.readHud().reqRed,420);
}
sim.setAiBlue(true);
for(let i=0;i<40;i++)sim.step(8);
assert.equal(sim.readHud().winner,-1);
assert.ok(ex.sim_records_len()>=2);
assert.ok(sim.readHud().reqBlue<420 && sim.readHud().reqRed<420);
console.log('14, 6, 0 openings and both commanders spending initial credits passed.');
