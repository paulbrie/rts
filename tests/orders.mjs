import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {applyMatchup,resolveMatchup} from '../web/src/matchup.js';
import {readOrders} from '../web/src/commander-orders.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
sim.init(45);
sim.step(8);
sim.step(8);
assert.equal(readOrders(sim,0).controller,'Manual');
assert.equal(readOrders(sim,1).controller,'Scripted');
assert.match(readOrders(sim,1).rows[0].order,/Priority/);
const library=[1,2].map(id=>{
  const weights=Array(276).fill(0);
  weights[264+id]=2;
  weights[267]=id===1?2:-2;
  return {weights,id,version:id,mode:'commander',hidden:8,generation:1};
});
sim.setAiBlue(true);
applyMatchup(sim,resolveMatchup([{commander:1},{commander:2}],library));
for(let i=0;i<50;i++)sim.step(8);
for(const side of [0,1]){
  const {controller,rows}=readOrders(sim,side);
  assert.equal(controller,'Network v'+(side+1));
  assert.equal(rows.length,6);
  assert.match(rows[0].order,side?/Hold Charlie/:/Assault Bravo/);
  assert.equal(rows[0].time,'00:06');
}
sim.setAiBlue(false);
assert.equal(readOrders(sim,0).rows.length,0);
assert.equal(readOrders(sim,1).rows.length,6);
sim.init(100);
assert.equal(readOrders(sim,1).rows.length,0);
console.log('Manual, scripted, independent network logs and restart passed.');
