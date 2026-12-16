import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {applyMatchup,resolveMatchup,trainingLineup} from '../web/src/matchup.js';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const library=['commander','tank','infantry'].map((mode,i)=>({
  mode,id:i+1,hidden:8,version:1,generation:6,weights:Array(mode==='commander'?284:222).fill(0),
}));
const draft=[{commander:1,tank:2,infantry:'script'},{commander:1,tank:2,infantry:3}];
const cmd=trainingLineup(draft,library,'commander');
const tank=trainingLineup(draft,library,'tank');
assert.equal(cmd.teams[0].commander,'script');
assert.equal(tank.teams[0].tank,'team');
assert.equal(tank.controllers[0].tank,'candidate');
assert.equal(cmd.controllers[1].commander.label,'Atlas v1');
assert.equal(tank.controllers[0].commander.id,1);
assert.equal(trainingLineup([{},{}],library,'tank').teams,null);
assert.throws(()=>trainingLineup([{}, {tank:1}],library,'tank'),/unavailable/);
assert.equal(draft[0].tank,2);
sim.init(41);
applyMatchup(sim,resolveMatchup(draft,library));
const live=structuredClone(sim.matchup);
let msg;
globalThis.self={postMessage:m=>{msg=m;}};
await import('../web/src/train-worker.js');
await self.onmessage({data:{type:'init',module:sim.wasmModule,settings:sim.preset.data}});
assert.equal(msg.type,'ready');
async function run(mode,teams,value=0){
  const weights=new Float32Array(mode==='commander'?284:222);
  weights[weights.length-6]=value;
  const cfg={scenario:1,evalTicks:1500,wZoneControl:45,wScoreLead:30,wAttrition:20,
    wSurvival:25,wEconomy:30,wWinBonus:50,wArmorKill:45,wDamage:24,wResupply:10,wZoneScore:12,wStandoff:10};
  await self.onmessage({data:{type:'eval',mode,idx:1,seedLo:59,seedHi:1,hiddenSize:8,cfg,teams,weights}});
  assert.equal(msg.type,'result',msg.error);
  assert.ok(msg.result.every(Number.isFinite));
  return msg.result;
}
const standard=await run('commander',null);
const rival=trainingLineup([{},draft[1]],library,'commander');
const custom=await run('commander',rival.teams);
assert.notDeepEqual(custom,standard);
assert.deepEqual(await run('commander',undefined),custom);
assert.deepEqual(await run('commander',null),standard);
// A copied live setup keeps both opening orders. Only Blue's trained slot changes.
const versions=[8,9].map(version=>({...library[0],id:version,version}));
const copied=[{commander:8,firstBuy:'artillery'},{commander:9,firstBuy:'attack-heli'}];
const opening=trainingLineup(copied,versions,'commander');
assert.equal(opening.controllers[0].commander,'candidate');
assert.equal(opening.controllers[1].commander.label,'Atlas v9');
assert.deepEqual(opening.controllers.map(t=>t.firstBuy),['artillery','attack-heli']);
assert.equal(trainingLineup(copied,versions,'tank').controllers[0].commander.label,'Atlas v8');
const ordered=await run('commander',opening.teams);
assert.deepEqual(await run('commander',undefined),ordered);
for(const side of [0,1]){
  const auto=structuredClone(opening.teams);
  auto[side].firstBuy='auto';
  assert.notDeepEqual(await run('commander',auto),ordered);
}
const first=await run('tank',tank.teams,3);
assert.notDeepEqual(await run('tank',undefined,-3),first);
assert.deepEqual(await run('tank',undefined,3),first);
// Only the minimums differ between these trials. Verify each side reaches
// the worker, including the third slot, and resetting clears the policy.
const settings=structuredClone(sim.preset.data);
Object.assign(settings[7],{startingUnits:0,start:600});
await self.onmessage({data:{type:'init',module:sim.wasmModule,settings}});
const defaults=await run('commander',null);
const minimums=[{alwaysOne:['support','stryker','artillery']},
  {alwaysOne:['attack-heli','transport','anti-air']}];
const doctrine=trainingLineup(minimums,library,'commander');
assert.deepEqual(doctrine.controllers.map(t=>t.alwaysOne),minimums.map(t=>t.alwaysOne));
assert.throws(()=>trainingLineup([{alwaysOne:['tank','tank']},{}],library,'tank'),/distinct/);
assert.equal(trainingLineup([{alwaysOne:['off','off','off']},{}],library,'tank').teams,null);
const maintained=await run('commander',doctrine.teams);
assert.deepEqual(await run('commander',undefined),maintained);
for(const side of [0,1]){
  const fewer=structuredClone(doctrine.teams);
  fewer[side].alwaysOne[2]='off';
  assert.notDeepEqual(await run('commander',fewer),maintained);
}
assert.deepEqual(await run('commander',null),defaults);
assert.deepEqual(sim.matchup,live);
assert.equal(sim.readHud().tickCount,0);
console.log('Custom opponent, candidate replacement, worker reuse, reset and live isolation passed.');
