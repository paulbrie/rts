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
const {WASM_URL}=await import('../web/src/battlefield.js');
const {loadSimWasm}=await import('../web/src/wasm-bridge.js');
const {applyMatchup,resolveMatchup}=await import('../web/src/matchup.js');
const {createSimulationLog}=await import('../web/src/simulation-export.js');
const bytes=readFileSync(new URL('../web/'+WASM_URL,import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const ex=sim.exports;
const snapshot=()=>createSimulationLog(sim).exportData().samples[0].units;
function init(size,capacity=4,cp=600,cap=40){
  for(const [key,value] of [[19,size],[7,capacity],[2,cp],[1,cap]])ex.sim_setting(7,key,value);
  sim.init(227700951);
}
function verify(units,capacity){
  const squads=units.filter(u=>u.kind===3);
  for(const u of squads){
    const carrier=units.find(v=>v.id===u.carrierId);
    assert.ok(carrier && [2,7].includes(carrier.kind) && carrier.side===u.side);
    assert.deepEqual([u.x,u.y,u.z],[carrier.x,carrier.y,carrier.z]);
    assert.ok(carrier.cargo<=capacity);
    assert.equal(carrier.cargo,squads.filter(s=>s.carrierId===carrier.id).length);
  }
  return squads;
}
for(const size of [0,2,3,5,6,8,10,14]){
  for(const capacity of [1,2,4]){
    init(size,capacity);
    const units=snapshot();
    assert.equal(units.length,2*size);
    assert.equal(sim.readHud().reqBlue,600);
    const squads=verify(units,capacity);
    if(size)assert.ok(squads.length>=2);
    if(size===14)assert.equal(squads.length,6);
  }
}
init(0,2,169);
assert.equal(sim.produce(3),-3);
assert.equal(ex.sim_records_len(),0);
assert.equal(sim.readHud().reqBlue,169);
init(0,1,600,1);
assert.equal(sim.produce(3),-2);
assert.equal(ex.sim_records_len(),0);
init(0,2,600,3);
assert.deepEqual(sim.infantryRide(),{carrier:null,vehicle:7,cost:170,slots:2});
const first=sim.produce(3);
const host=ex.sim_roster_carrier(first);
assert.deepEqual(sim.infantryRide(),{carrier:host,vehicle:null,cost:75,slots:1});
assert.equal(ex.sim_roster_carrier(sim.produce(3)),host);
assert.equal(sim.readHud().reqBlue,355);
assert.equal(sim.infantryRide().slots,2);
assert.equal(sim.produce(3),-2);
assert.equal(ex.sim_records_len(),3);
verify(snapshot(),2);
init(0);
const heli=sim.produce(2);
assert.equal(ex.sim_roster_carrier(sim.produce(3)),heli);
sim.selectUnit(heli);
sim.orderMove(0,0);
assert.equal(sim.infantryRide().carrier,null);
const models=[{mode:'commander',id:1,version:1,hidden:8,generation:0,weights:Array(284).fill(0)}];
init(0);
sim.setAiBlue(true);
applyMatchup(sim,resolveMatchup([{commander:1,firstBuy:'infantry'},{firstBuy:'infantry'}],models));
sim.step(8);
const both=snapshot();
assert.equal(verify(both,4).length,2);
for(const side of [0,1]){
  const carrier=both.find(u=>u.side===side&&u.kind===7);
  assert.ok(carrier.assignedZone && carrier.cargo===1);
}
console.log(km+' km · starting armies, seat reuse, manual orders, CP, cap and both commanders passed');

// A human's unload should take precedence over automatic reallocation.
const blue=both.find(u=>u.side===0 && u.kind===7);
const squad=both.find(u=>u.carrierId===blue.id);
sim.selectUnit(blue.id);
sim.orderUnload();
for(let i=0;i<20;i++)sim.step(8);
assert.equal(ex.sim_roster_carrier(squad.id),-1);
assert.ok(snapshot().some(u=>u.id===squad.id && u.kind===3));
