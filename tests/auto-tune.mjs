import assert from 'node:assert/strict';
import { tuneMutation, restoreMutation } from '../web/src/auto-tune.js';
import { unitStatus } from '../web/src/unit-status.js';

const base = { mutationSigma: 0.30, mutationRate: 0.18 };
const cfg = { ...base };
const gen = (generation, stagnationGens = generation - 1, fitnessStd = 10) =>
  ({ generation, stagnationGens, fitnessStd });
assert.equal(tuneMutation(cfg,gen(6)), false);
assert.equal(tuneMutation(cfg,gen(102)), true);
assert.equal(cfg.mutationSigma, 0.42);
assert.equal(cfg.mutationRate, 0.18);
const resumed = JSON.parse(JSON.stringify(cfg));
for (let i = 102; i < 108; i++) assert.equal(tuneMutation(resumed,gen(i)), false);
assert(tuneMutation(resumed,gen(108)));
assert.equal(resumed.mutationRate, 0.26);
for (let i=109; i<=200; i++) tuneMutation(resumed,gen(i));
assert.equal(resumed.mutationSigma, 0.65);
assert.equal(resumed.mutationRate, 0.40);
assert(tuneMutation(resumed,gen(201,0)));
assert.deepEqual(resumed,base);
assert(tuneMutation(resumed,gen(204,3,1)));
assert.equal(resumed.mutationRate,0.26);
restoreMutation(resumed);
assert.deepEqual(resumed,base);
assert.equal(tuneMutation({...base,autoTune:false},gen(102)),false);
assert.equal(unitStatus(0),'Hold');
assert.equal(unitStatus(2 << 8),'Assault');
assert.equal(unitStatus(8 << 8),'Escape');
assert.equal(unitStatus((7 << 8) | 4),'Resupply');
assert.equal(unitStatus(64),'Garrison');
console.log('Auto-tuning, limits, cooldown, restore, manual control and unit labels passed.');

// Feed deterministic scores to isolated WASM trainers without touching user saves.
import { readFile } from 'node:fs/promises';
import { loadSimWasm } from '../web/src/wasm-bridge.js';
const bytes = await readFile(new URL('../web/sim.wasm', import.meta.url));
const sim = await loadSimWasm('data:application/wasm;base64,' + bytes.toString('base64'));
for (const mode of ['commander','attack-heli']) {
  const read = () => mode === 'commander' ? sim.readCmdTrainerStatus() : sim.readTrainerStatus();
  const config = {...base, hiddenSize: 12, eliteCount: 2, evalTicks: 900, popSize: 8};
  const apply = () => mode === 'commander' ? sim.setCmdTrainerConfig(config) : sim.setTrainerConfig(config);
  apply();
  for (let g=1; g<=14; g++) {
    sim.beginParallelGen(mode);
    for (let i=0; i<8; i++) {
      const result = new Float32Array(13);
      result[0] = i * 10 + (g === 14 ? 100 : 0);
      assert.equal(sim.submitParallelEval(mode,i,result),i===7);
    }
    const st = read();
    assert.equal(st.generation,g);
    if (tuneMutation(config,st)) apply();
    if (g===7) assert.equal(config.mutationSigma,0.42);
    if (g===13) assert.equal(config.mutationRate,0.26);
  }
  assert.equal(config.mutationSigma,0.30);
  assert.equal(config.mutationRate,0.18);
  console.log(mode,'WASM stagnation and recovery passed');
}
