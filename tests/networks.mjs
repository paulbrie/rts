import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {openSettings} from '../settings-db.mjs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {summarizeExam,deployNetwork,snapshotNetwork,networkModes} from '../web/src/network-library.js';

const dir=mkdtempSync(tmpdir()+'/networks-');
const file=dir+'/library.sqlite';
const wasm=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+wasm.toString('base64'));
const ex=sim.exports;
let db=openSettings(file,sim.preset.data);
try{
  sim.cmdTrainerReset(8,321);
  sim.trainerReset(16,544);
  const a=db.saveNetwork(snapshotNetwork(sim,'commander','Alpha'));
  const b=db.saveNetwork(snapshotNetwork(sim,'attack-heli','Bravo'));
  sim.cmdTrainerReset(12,743);
  sim.trainerReset(8,944);
  const c=db.saveNetwork(snapshotNetwork(sim,'commander','Charlie'));
  assert.deepEqual([a.version,b.version,c.version],[1,1,2]);
  assert.throws(()=>db.saveNetwork({...a,mode:'attack-heli'}));
  db.close();
  db=openSettings(file,sim.preset.data);
  assert.deepEqual(db.listNetworks(),[c,b,a]);
  const champions=networkModes.map(m=>sim.copyBestWeightsForExam(m));
  const readLive=n=>Array.from(new Float32Array(ex.memory.buffer,ex.sim_live_network_ptr(n.mode==='commander'?1:0,0),n.weights.length));
  sim.cmdTrainerWatchLive(true,1123);
  for(const n of [a,b])deployNetwork(sim,n.mode,n);
  sim.step(5);
  assert.deepEqual(readLive(a),a.weights);
  assert.deepEqual(readLive(b),b.weights);
  deployNetwork(sim,'commander',c);
  assert.deepEqual(readLive(b),b.weights);
  assert.deepEqual(networkModes.map(m=>sim.copyBestWeightsForExam(m)),champions);
  for(const mode of networkModes){
    const cmd=mode==='commander';
    const rows=cmd?[[28,1,-3,.5,0,0],[134,2,5,.75,0,1]]:
      [[89,1,357,.4,1,-3,0],[126,3,630,.9,0,9,1]];
    const summary=summarizeExam(mode,rows);
    sim.applyParallelExamResults(mode,rows);
    const native=cmd?sim.readCmdTrainerStatus():sim.readTrainerStatus();
    assert.equal(summary.examWinRate,.5);
    for(const key of ['examWinRate','examAvgFitness',...(cmd?['examAvgZones','examScoreLead','examAvgForceRatio']:['examAvgKills','examAvgSurvival'])])
      assert(Math.abs(summary[key]-native[key])<.0001,key);
    const arr=cmd?sim.views().cmdTrainerExamDetails:sim.views().trainerExamDetails;
    assert.deepEqual(Array.from(arr.slice(0,8)),summary.details.map(Math.fround));
  }
  assert.throws(()=>deployNetwork(sim,'commander',b));
  console.log('Independent SQLite versions, separate live weights and trainer preservation passed.');
}finally{db.close();rmSync(dir,{recursive:true});}
