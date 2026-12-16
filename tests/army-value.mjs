import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {createSimulationLog} from '../web/src/simulation-export.js';
import {armyHistory,armyValues} from '../web/src/army-value.js';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const settings=sim.preset.data;
assert.deepEqual(armyValues([],settings),[0,0]);
assert.deepEqual(armyValues([{side:1,kind:7},{side:1,kind:3,carrierId:0},{side:0,kind:0}],settings),
  [settings[0].cost,settings[8].cost+settings[3].cost]);
const {samples,push}=armyHistory();
sim.init(123);
sim.setAiBlue(true);
const log=createSimulationLog(sim,push);
const first=log.exportData().samples[0];
assert.equal(first.armyValue[0],first.armyValue[1]);
assert.ok(first.armyValue[1]>0);
assert.equal(samples.length,1);
for(let i=0;i<10;i++){
  sim.step(30);sim.step(30);
  log.record(sim.readHud());
}
const last=log.exportData().samples.at(-1);
assert.equal(samples.length,11);
assert.deepEqual(samples.at(-1).values,last.armyValue);
assert.deepEqual(last.armyValue,armyValues(last.units,settings));
sim.init(123);
log.record(sim.readHud());
assert.equal(samples.length,1);
push(555,{seconds:900,armyValue:[11,22]});
assert.deepEqual(samples,[{t:900,values:[11,22]}]);
console.log('Full army totals, cargo, hidden units, per-second history and restarts passed.');
