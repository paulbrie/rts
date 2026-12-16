import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const wasm=new WebAssembly.Module(readFileSync(new URL('../web/sim.wasm',import.meta.url)));
const ex=new WebAssembly.Instance(wasm).exports;
ex.sim_setting(7,18,1);
ex.sim_setting(7,0,10000);
ex.worker_select_pilot(0);
ex.worker_set_heli_config(1,8,1500,1,1,1,1,1,1,150);
function evaluate(full){
  ex.worker_end_policy(0,0);
  ex.worker_full_match(full);
  ex.worker_eval_heli(8,47,0);
  return ex.worker_elapsed_ticks();
}
assert.equal(evaluate(0),1500);
assert.equal(evaluate(1),3600);
assert.equal(evaluate(0),1500);
console.log('25-second limit, full match to 60-second clock and return to short duration passed');
