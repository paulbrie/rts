import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {flightReport,trainingReports} from '../web/src/telemetry.js';
const wasm=new WebAssembly.Module(readFileSync(new URL('../web/sim.wasm',import.meta.url)));
function evaluate(seed,traced){
  const ex=new WebAssembly.Instance(wasm).exports;
  ex.worker_select_pilot(1);
  ex.worker_set_heli_config(0,8,360,1,1,1,1,1,1,1);
  (traced?ex.worker_eval_traced:ex.worker_eval_heli)(8,seed,0);
  const trace=Array.from(new Float32Array(ex.memory.buffer,ex.worker_trace_ptr(),ex.worker_trace_len()));
  const results=Array.from(new Float32Array(ex.memory.buffer,ex.worker_result_ptr(),14));
  return {trace,results};
}
for(const seed of [47,97,203]){
  const sample=evaluate(seed,true);
  assert.deepEqual(sample,evaluate(seed,true));
  assert.deepEqual(sample.results,evaluate(seed,false).results);
  const {flights}=flightReport(sample.trace);
  assert.equal(flights.length,2);
  assert.deepEqual(flights[0].samples.map(row=>row.tick),[0,60,120,180,240,300,360]);
  const reports=trainingReports('test');
  reports.add({mode:'attack-heli',generation:10,trace:sample.trace});
  assert.equal(reports.read({unitId:flights[0].id}).flights.length,1);
  assert.ok(JSON.stringify(reports.read({})).length<60000);
}
const {flights}=flightReport([0,1,0,-200,10,0,20,2,1,1,0,0,0,
  60,1,0,-380,10,0,30,5,1,1,0,1,1,120,1,120,-380,10,0,50,9,1,1,0,0,0]);
assert.equal(flights.length,2);
assert.deepEqual(flights[0].events.map(e=>e[1]),['entered HQ area','HP increased','ammo increased']);
assert.deepEqual(flights[1].events,[]);
console.log('Three deterministic seeds, unchanged evaluation, sample timing and event detection passed.');
