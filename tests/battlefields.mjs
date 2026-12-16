import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// A browser loads one size per page. Isolate imports the same way here.
if(!process.argv[2]){
  for(const km of [1,2,3])execFileSync(process.execPath,[fileURLToPath(import.meta.url),String(km)],{stdio:'inherit'});
  process.exit(0);
}
const km=Number(process.argv[2]);
globalThis.location=new URL('http://localhost/?map='+km);
const {loadSimWasm}=await import('../web/src/wasm-bridge.js');
const {NUM_ZONES,WASM_URL,MAP_HALF,HQ_X,fogCell}=await import('../web/src/battlefield.js');
const {applyMatchup,resolveMatchup,switchCommander,examLineup}=await import('../web/src/matchup.js');
const {readOrders}=await import('../web/src/commander-orders.js');
const {createSimulationLog}=await import('../web/src/simulation-export.js');
const {RtsCamera}=await import('../web/src/camera.js');
const {TERRAIN_SHADER}=await import('../web/src/shaders.js');
const bytes=readFileSync(new URL('../web/'+WASM_URL,import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
assert.equal(sim.exports.sim_map_km(),km);
assert.equal(NUM_ZONES,km*2+1);
assert.equal(fogCell(0,0),2080);
assert.equal(fogCell(MAP_HALF-1,MAP_HALF-1),4095);
assert.ok(TERRAIN_SHADER.includes('zi < '+NUM_ZONES+'u'));
const library=[1,2].map(id=>({mode:'commander',id,version:id,hidden:8,generation:1,weights:Array(284).fill(0)}));
const draft=[{size:3,commander:1,commander3:2},{commander2:1,alwaysOne:['tank'],firstBuy:'infantry'}];
const exam=examLineup('custom',draft,library,'commander','Test');
assert.equal(exam.controllers[0].commander,'candidate');
assert.equal(exam.controllers[0].partners[1].id,2);
assert.equal(exam.controllers[1].partners[0].id,1);
assert.match(exam.details,/First buy Infantry/);
assert.match(exam.details,/Always 1 Tank/);
assert.equal(examLineup('scripted',[{},{}],library,'tank','Test').battle,true);
assert.equal(examLineup('training',[{},{}],library,'tank','Test').battle,false);
assert.throws(()=>resolveMatchup([{size:4},{}],library));
assert.throws(()=>resolveMatchup([{size:2,commander2:9},{}],library));
for(const size of [3,2,1]){
  draft[0].size=size;
  sim.init(123);
  sim.setAiBlue(true);
  applyMatchup(sim,resolveMatchup(draft,library));
  sim.step(8);
  const dump=createSimulationLog(sim).exportData();
  const {zones,units}=dump.samples.at(-1);
  assert.equal(dump.mapSizeMetres,km*1000);
  assert.equal(zones.length,NUM_ZONES);
  const camera=new RtsCamera();
  for(const zone of zones){
    camera.focus(zone.x,zone.z);
    assert.equal(camera.goalX,zone.x);
    assert.equal(camera.goalZ,zone.z);
    assert.ok(zone.radius>=58);
  }
  assert.ok(dump.obstacles.some(o=>Math.abs(o.x)===HQ_X+10));
  for(const side of [0,1]){
    const team=units.filter(u=>u.team===dump.teamOrder[side]);
    assert.equal(new Set(team.map(u=>u.commander)).size,size);
    for(let seat=0;seat<size;seat++){
      const log=readOrders(sim,side,seat);
      const expected=seat===1?side===1:side===0;
      assert.equal(log.controller.startsWith('Network'),expected);
      assert.ok(log.rows[0]&&!log.rows[0].order.includes('undefined'));
    }
  }
  if(size>1){
    const first=readOrders(sim,0);
    switchCommander(sim,0,library[1],1);
    assert.deepEqual(readOrders(sim,0),first);
    assert.equal(readOrders(sim,0,1).controller,'Network v2');
    assert.equal(readOrders(sim,0,1).rows.length,0);
  }
}
assert.equal(exam.teams[0].partners.length,2);
let msg;
globalThis.self={postMessage:m=>{msg=m;}};
await import('../web/src/train-worker.js');
await self.onmessage({data:{type:'init',module:sim.wasmModule,settings:sim.preset.data}});
assert.equal(msg.type,'ready');
async function evaluate(teams){
  const cfg={scenario:1,evalTicks:1200,wZoneControl:45,wScoreLead:30,wAttrition:20,wSurvival:25,wEconomy:30,wWinBonus:50};
  await self.onmessage({data:{type:'eval',mode:'commander',idx:1,seedLo:59,seedHi:1,hiddenSize:8,cfg,teams,weights:new Float32Array(284)}});
  assert.equal(msg.type,'result',msg.error);
  assert.ok(msg.result.every(Number.isFinite));
  return msg.result;
}
const first=await evaluate(exam.teams);
assert.deepEqual(await evaluate(undefined),first);
await evaluate(null);
assert.deepEqual(await evaluate(exam.teams),first);
console.log(km+' km · '+NUM_ZONES+' zones · 1v1, 2v2, 3v3, exam workers and reset passed');
