import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSimWasm } from '../web/src/wasm-bridge.js';
import { defaults } from '../web/src/settings-schema.js';

const bytes = readFileSync(new URL('../web/sim.wasm',import.meta.url));
const data = defaults((await WebAssembly.instantiate(bytes)).instance.exports);
for (const row of [0,1,2,3,4,6,8]) {
  assert.equal(data[row].airRange,0);
  assert.equal(data[row].airDamage,0);
  Object.assign(data[row],{airRange:225,airDamage:48});
}
data[5].airRange=250;
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'),{id:1,data});
for (const row of [0,1,2,3,4,6,8]) {
  assert.equal(sim.preset.data[row].airRange,0);
  assert.equal(sim.preset.data[row].airDamage,0);
  assert.equal(sim.exports.sim_setting(row,9,225),0);
  assert.equal(sim.exports.sim_setting(row,11,48),0);
}
assert.equal(sim.exports.sim_setting(5,9,NaN),250);
sim.init(42);
sim.setFogEnabled(false);
const sides=[{},{}];
const units=sim.views().units;
for(let i=0;i<sim.readHud().renderUnitTotal*16;i+=16){
  sides[units[i+9]][units[i+8]]=units[i+12];
}
const [blue,red]=sides;
for (const target of [red[1],red[2]]) {
  assert.ok(Number.isInteger(target));
  sim.selectUnit(blue[3]);
  sim.orderMove(10,10);
  const moving=sim.readHud().selectedOrder;
  assert.equal(sim.orderAttackUnit(target),0);
  assert.equal(sim.readHud().selectedOrder,moving);
  sim.selectUnit(blue[5],true);
  assert.equal(sim.orderAttackUnit(target),1);
  sim.selectUnit(blue[3]);
  assert.equal(sim.readHud().selectedOrder,moving);
  sim.selectUnit(blue[5]);
  assert.equal(sim.readHud().selectedOrder,3);
}
sim.selectUnit(blue[3]);
assert.equal(sim.orderAttackUnit(red[0]),1);
console.log('Legacy air settings, manual orders, and mixed selections passed.');
