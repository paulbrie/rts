import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {pilotModes,snapshotNetwork,deployNetwork} from '../web/src/network-library.js';
import {openSettings} from '../settings-db.mjs';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const store=openSettings(':memory:',sim.preset.data);
let message;
globalThis.self={postMessage:m=>{message=m}};
await import('../web/src/train-worker.js');
await self.onmessage({data:{type:'init',module:sim.wasmModule,settings:sim.preset.data}});
assert.equal(message.type,'ready');
const cfg={scenario:0,popSize:12,hiddenSize:12,eliteCount:3,evalTicks:600,mutationRate:.18,mutationSigma:.3,
  wArmorKill:45,wDamage:14,wSurvival:35,wResupply:22,wZoneScore:18,wStandoff:12};
const saved=[];
for(const [kind,mode] of pilotModes.entries()){
  sim.selectPilot(kind);
  sim.setTrainerConfig(cfg);
  assert.equal(sim.readTrainerStatus().generation,0);
  sim.beginParallelGen(mode);
  const [seedLo,seedHi]=sim.getGenSeed(mode);
  const scores=new Set();
  for(let idx=0;idx<cfg.popSize;idx++){
    const weights=sim.copyPopCandidateWeights(mode,idx);
    await self.onmessage({data:{type:'eval',idx,mode,weights,seedLo,seedHi,cfg,hiddenSize:12}});
    assert.ok(message.result.every(Number.isFinite));
    scores.add(message.result[0]);
    sim.submitParallelEval(mode,idx,message.result);
  }
  console.log(mode,scores.size,'distinct scores');
  if(kind!==1)assert.ok(scores.size>1);
  const snap=snapshotNetwork(sim,mode,'Test');
  assert.equal(snap.generation,1);
  store.saveNetwork(snap);
  store.write({action:'run',id:1,run:crypto.randomUUID(),mode,generation:1,score:1,config:cfg});
  saved.push(snap);
}
for(const [kind,mode] of pilotModes.entries()){
  sim.selectPilot(kind);
  assert.deepEqual(snapshotNetwork(sim,mode,'Test'),saved[kind]);
  sim.trainerWatchLive(0,42);
  deployNetwork(sim,mode,saved[kind]);
  sim.step(6);
  const id=sim.readNnTelemetry().inspectedUnitId;
  const units=sim.views().units;
  assert.ok(Array.from({length:sim.readHud().renderUnitTotal},(_,i)=>i*16)
    .some(o=>units[o+12]===id && units[o+8]===kind && units[o+9]===0),mode);
}
store.close();
