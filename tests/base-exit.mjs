import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const ex=sim.exports;
ex.sim_setting(7,19,0);
ex.sim_setting(7,2,300);
for (const seed of [47,97,203]){
  sim.init(seed);
  const ids=[sim.produce(3),sim.produce(3),sim.produce(3)];
  function positions(){
    const p=ex.sim_diagnostics_ptr();
    const data=new Float32Array(ex.memory.buffer,p,4+28*new Float32Array(ex.memory.buffer,p,1)[0]);
    const points=[];
    for(let j=4;j<data.length;j+=28)if(ids.includes(data[j]))points.push([data[j+4],data[j+6]]);
    return points;
  }
  const initial=positions();
  assert.equal(initial.length,3);
  for(let i=0;i<3;i++)for(let j=0;j<i;j++)
    assert.ok(Math.hypot(initial[i][0]-initial[j][0],initial[i][1]-initial[j][1])>=8.1);
  for(let i=0;i<375;i++)sim.step(8);
  const after=positions();
  console.log(seed,initial,after);
  assert.ok(after.length===3 && after.every(([x])=>x>-320));
}
