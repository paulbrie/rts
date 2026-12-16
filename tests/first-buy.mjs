import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {applyMatchup,resolveMatchup,trainingLineup,applyWorkerMatchup} from '../web/src/matchup.js';
import {pilotModes} from '../web/src/network-library.js';
import {records} from '../web/src/unit-roster.js';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const ex=sim.exports;
const library=[{mode:'commander',id:1,hidden:8,generation:0,weights:Array(284).fill(0)}];
function purchases(side){
  const read=records(sim);
  return Array.from({length:ex.sim_records_len()},(_,i)=>read(i))
    .filter(u=>u.side===side&&u.spawnTick>0).map(u=>u.kind);
}
function start(blue,red,units=0,credits=600){
  ex.sim_setting(7,19,units);
  ex.sim_setting(7,2,credits);
  sim.init(97);
  sim.setAiBlue(true);
  applyMatchup(sim,resolveMatchup([{commander:1,firstBuy:blue},{firstBuy:red}],library));
  assert.equal(ex.sim_records_len(),units*2);
}
for(const [id,mode] of pilotModes.entries()){
  start(mode,pilotModes[7-id]);
  sim.step(30);
  for(const [side,kind] of [id,7-id].entries()){
    assert.deepEqual(purchases(side),kind===3?[3,7]:[kind]);
  }
}
for(const count of [0,6,14]){
  start('artillery','support',count);
  sim.step(30);
  assert.deepEqual(purchases(0),[6]);
  assert.deepEqual(purchases(1),[4]);
  for(let i=0;i<4;i++)sim.step(30);
  assert.notEqual(purchases(0)[1],6);
  assert.notEqual(purchases(1)[1],4);
}
start('attack-heli','attack-heli',0,188);
sim.step(30);
for(const side of [0,1])assert.deepEqual(purchases(side),[]);
for(let i=0;i<3;i++)sim.step(30);
for(const side of [0,1])assert.deepEqual(purchases(side),[1]);
const lineup=trainingLineup([{firstBuy:'stryker'},{firstBuy:'artillery'}],library,'commander');
assert.equal(lineup.controllers[1].firstBuy,'artillery');
applyWorkerMatchup(ex,lineup.teams);
ex.sim_setting(7,2,600);
ex.worker_set_cmd_config(0,8,900,1,1,1,1,1,1,0);
function run(){
  ex.worker_eval_cmd(8,123,0);
  return new Float32Array(ex.memory.buffer,ex.worker_result_ptr(),14).slice();
}
const first=run();
assert.deepEqual(run(),first);
applyWorkerMatchup(ex,null);
assert.notDeepEqual(run(),first);
const draft=[
  {commander:1,firstBuy:'support',alwaysOne:['support','stryker','artillery']},
  {firstBuy:'infantry',alwaysOne:['transport','infantry','anti-air']},
];
const teams=resolveMatchup(draft,library);
assert.throws(()=>resolveMatchup([{alwaysOne:['tank','tank']},{}],library),/distinct/);
for(const seed of [29,31]){
  sim.init(seed);
  sim.setAiBlue(true);
  applyMatchup(sim,teams);
  assert.deepEqual(sim.matchup.map(t=>t.alwaysOne),draft.map(t=>t.alwaysOne));
  for(let i=0;i<6;i++)sim.step(30);
  assert.deepEqual(purchases(0).slice(0,3),[4,7,6]);
  assert.deepEqual(purchases(1).slice(0,3),[3,2,5]);
}
console.log('Both commanders, eight first buys, credit reservation, starting armies and worker resets passed.');
