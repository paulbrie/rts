import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {upgradeWeights,upgradeNetwork,validateNetwork} from '../web/src/network-library.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
function forward(x,h,k,w){
  function layer(input,n,offset) {
    const biases=offset+input.length*n;
    return Array.from({length:n},(_,j)=>Math.tanh(input.reduce((sum,v,i)=>sum+v*w[offset+j*input.length+i],w[biases+j])));
  }
  return layer(layer(x,h,0),k,(x.length+1)*h);
}
for(const i of [20,16,18])for(const h of [8,12,16]){
  const cmd=i===20,o=cmd?12:6;
  const old=Array.from({length:h*(i+1+o)+o},(_,j)=>Math.fround(Math.cos(j*1.72)*.3));
  const next=upgradeWeights(cmd,h,old);
  for(let trial=0;trial<6;trial++){
    const x=Array.from({length:i},(_,j)=>Math.sin(j+trial));
    assert.deepEqual(forward(x,h,o,old),forward(x.concat(cmd?[.75]:Array(20-i).fill(.8)),h,o,next));
  }
  const saved={mode:cmd?'commander':'tank',hidden:h,weights:old,generation:12};
  validateNetwork(upgradeNetwork(saved));
  assert.equal(saved.weights.length,old.length);
  const restore=cmd?sim.restoreCmdTrainerSnapshot:sim.restoreTrainerSnapshot;
  assert.ok(restore(h,saved));
  assert.deepEqual(Array.from(sim.copyBestWeightsForExam(saved.mode)),next);
  const st=cmd?sim.readCmdTrainerStatus():sim.readTrainerStatus();
  assert.equal(st.generation,12);
  assert.equal(st.weightCount,next.length);
}
assert.equal(sim.readCmdTelemetry().inputs.length,21);
assert.equal(sim.readNnTelemetry().inputs.length,20);
console.log('Legacy commander and unit outputs preserved across all hidden sizes.');
