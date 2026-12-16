import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadSimWasm } from '../web/src/wasm-bridge.js';
import { createSimulationLog } from '../web/src/simulation-export.js';

const bytes = await readFile(new URL('../web/sim.wasm', import.meta.url));
const sim = await loadSimWasm('data:application/wasm;base64,' + bytes.toString('base64'));
sim.init(321);
const log = createSimulationLog(sim);
const initial = log.exportData();
assert.equal(initial.samples.length, 1);
assert.equal(initial.samples[0].units.length, 28);
assert.equal(initial.obstacles.filter(o => o.type === 'hangar').length, 4);
const heli = initial.samples[0].units.find(u => u.team === 'Vanguard' && u.airborne);
sim.selectUnit(heli.id, false);
sim.orderMove(-385, 40, false);
for (let t = 0; t < 125; t += 5) {
  sim.step(5);
  log.record(sim.readHud());
}
const file = JSON.parse(JSON.stringify(log.exportData()));
assert.deepEqual(file.samples.map(s => s.tick), [0,60,120,125]);
const selected = file.samples.at(-1).units.find(u => u.selected);
assert.equal(selected.orderX, -385);
assert.equal(selected.orderZ, 40);
assert(selected.speedKmh > 0);
assert.equal(initial.samples[0].units.find(u => u.id === heli.id).speedKmh, 0);
assert.equal(log.exportData().samples.length, 4);
sim.init(123);
const next = log.exportData();
assert.equal(next.seed, 123);
assert.equal(next.samples.length, 1);
assert.equal(next.samples[0].tick, 0);
console.log('Simulation history, both teams, orders, JSON round trip and restart passed.');
