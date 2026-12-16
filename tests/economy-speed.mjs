import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {controls,validControls} from '../web/src/interface-actions.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
sim.init(21);
assert.equal(sim.preset.data[7].income,3);
assert.equal(sim.preset.data[7].killReward,0.25);
for(const speed of controls.speed){
  assert.ok(validControls({speed}));
  sim.setSpeed(speed);
  assert.equal(sim.readHud().simSpeed,speed);
}
assert.equal(sim.readHud().simSpeed,16);
assert.ok(!validControls({speed:17}));
sim.step(48);
assert.equal(sim.readHud().tickCount,48);
sim.step(12);
assert.equal(sim.readHud().reqBlue,263);
sim.setPaused(true);
sim.step(16);
assert.equal(sim.readHud().tickCount,60);
console.log('Economy defaults, speed selection through 16x, 48-tick frames and pause passed.');
