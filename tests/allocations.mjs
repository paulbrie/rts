import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

if(!process.argv[2]){
  for(const km of [1,2,3])execFileSync(process.execPath,[fileURLToPath(import.meta.url),String(km)],{stdio:'inherit'});
  process.exit(0);
}
const km=Number(process.argv[2]);
globalThis.location=new URL('http://localhost/?map='+km);
const {loadSimWasm}=await import('../web/src/wasm-bridge.js');
const {ZONE_NAMES,WASM_URL}=await import('../web/src/battlefield.js');
const {applyMatchup,resolveMatchup,switchCommander}=await import('../web/src/matchup.js');
const {readOrders}=await import('../web/src/commander-orders.js');
const {createSimulationLog}=await import('../web/src/simulation-export.js');
const bytes=readFileSync(new URL('../web/'+WASM_URL,import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const models=[1,2].map(id=>{
  const weights=Array(284).fill(0);
  if(id===2)weights[273]=4; // strongly prefer the second slot in each group
  return {mode:'commander',id,version:id,hidden:8,generation:1,weights};
});
const total=a=>a.reduce((sum,n)=>sum+n,0);
for(const size of [1,2,3]){
  sim.init(42);
  const seats={size,commander:1,commander2:1,commander3:1};
  applyMatchup(sim,resolveMatchup([seats,{}],models));
  sim.setAiBlue(true);
  sim.step(8);
  const snapshot=()=>createSimulationLog(sim).exportData().samples[0].units;
  const check=()=>{
    const units=snapshot();
    for(const side of [0,1])for(let seat=0;seat<size;seat++){
      const selected=units.filter(u=>u.side===side&&(u.commander??1)===seat+1);
      const counts=readOrders(sim,side,seat).assigned;
      assert.deepEqual(counts,ZONE_NAMES.map(name=>selected.filter(u=>u.assignedZone===name).length));
      assert.ok(total(counts)<=selected.length);
      if(size===1)assert.ok(counts.every(n=>n>0),JSON.stringify(counts));
    }
  };
  check();
  if(size===1){
    const before=readOrders(sim,0).assigned;
    switchCommander(sim,0,models[1]);
    assert.equal(total(readOrders(sim,0).assigned),0);
    for(let i=0;i<8;i++)sim.step(8);
    const after=readOrders(sim,0).assigned;
    assert.ok(after[1]>before[1]);
    if(km>1)assert.ok(after[4]>before[4]);
    const unit=snapshot().find(u=>u.side===0&&u.assignedZone&&!u.airborne);
    sim.selectUnit(unit.id,false);
    sim.orderMove(180,120,false);
    assert.equal(sim.exports.sim_unit_zone(unit.id),-1);
    assert.equal(total(readOrders(sim,0).assigned),total(after)-1);
  }
  sim.setAiBlue(false);
  for(let seat=0;seat<size;seat++)assert.equal(total(readOrders(sim,0,seat).assigned),0);
  sim.init(42);
  assert.equal(total(readOrders(sim,1).assigned),0);
}
console.log(km+' km · weighted allocations, live counts, manual override and reset passed');
