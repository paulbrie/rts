import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import starter from '../web/src/oracle-starter.js';
import {roster,actualMix,fit,predict,randomSource,unknown,validModel} from '../web/src/oracle-model.js';
import {trainOracle} from '../web/src/oracle-training.js';
import {createObserver,teamEstimates} from '../web/src/oracle.js';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {defaults} from '../web/src/settings-schema.js';

assert.ok(validModel(starter));
assert.equal(starter.weights.length,224);
assert.equal(predict(starter.weights,[0,0,1,0,0,0,0,1]).label,unknown);
for(const [counts,label] of [[[5,0,1,7,0,43,1,0],6],[[6,0,0,7,0,48,1,0],6],[[1,0,0,1,0,0,0,8],7]]){
  assert.equal(actualMix(counts),label);
  assert.equal(predict(starter.weights,counts).label,label);
}
const rand=randomSource(8324),train=[];
for(let i=0;i<180;i++){
  const counts=Array(8).fill(0),label=i%8;
  const packed=roster(label,rand);
  for(let j=0;j<10;j++)counts[(packed>>>(j*3))&7]++;
  assert.equal(actualMix(counts),label);
  const result=predict(starter.weights,counts);
  assert.ok(Math.abs(result.probs.reduce((s,v)=>s+v,0)-1)<1e-8);
  train.push({counts,label,seconds:30});
}
const missed={counts:Array(8).fill(0),seconds:30,label:0};
const test=fit(train,[missed],92);
assert.equal(test.validation.matrix[0][unknown],1);
assert.equal(test.validation.correct,0);
assert.deepEqual(test.weights,fit(train,train.slice(0,12),92).weights);

// Distinct sightings in the same simulated second update both displays
// without advancing the chart or accessing the post-match records.
const counts=new Uint32Array(16);
let seed=10;
const observe=createObserver({exports:{
  sim_match_seed:()=>seed,sim_oracle_counts:()=>0,memory:{buffer:counts.buffer}
}});
const frame=tickCount=>observe({tickCount,winner:-1},starter);
assert.deepEqual(teamEstimates(frame(0)).map(t=>t.detail),['0/3 seen','0/3 seen']);
counts[7]=2;
assert.equal(teamEstimates(frame(2))[1].detail,'2/3 seen');
assert.equal(frame(2),undefined);
assert.equal(frame(3),undefined);
counts[7]=8;
counts[8]=10;
const live=frame(4);
assert.deepEqual(teamEstimates(live).map(t=>[t.team,t.estimate,t.actual]),[
  ['Blue','Armor-heavy',undefined],['Red','Stryker-heavy',undefined]
]);
assert.ok(live.estimates.every(e=>e.series.length===1));
assert.deepEqual(teamEstimates({...live,actual:[0,5]}).map(t=>t.actual),['Balanced','Support-heavy']);
assert.ok(frame(60).estimates.every(e=>e.series.length===2));
seed++;
counts.fill(0);
assert.ok(frame(60).estimates.every(e=>!e.n && e.series.length===1));

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const ex=sim.exports;
ex.sim_setting(7,18,1);
ex.sim_setting(7,2,0);
ex.sim_setting(7,3,0);
sim.init(351);
const sample=createObserver(sim);
const initial=sample(sim.readHud(),starter);
assert.equal(initial.actual,undefined);
sim.setFogEnabled(false);
assert.deepEqual(sample(sim.readHud(),starter,true),initial);
sim.setAiBlue(true);
for(let i=0;i<75;i++)sim.step(48);
const final=sample(sim.readHud(),starter);
assert.equal(sim.readHud().winReason,3);
assert.equal(final.seconds,60);
assert.deepEqual(final.actual,[0,0]);
assert.ok(final.estimates.every(side=>side.n>0&&side.n<=14));
assert.equal(sample(sim.readHud(),starter),undefined);
sim.init(351);
assert.deepEqual(sample(sim.readHud(),starter),initial);

const calls=[];
let alloc=0;
const mock={
  memory:{buffer:new ArrayBuffer(4000)},
  sim_setting(){},worker_matchup(){},
  worker_team_network(side){return side===0?100:1400;},
  worker_oracle_begin(map){calls.push([map,new Float32Array(this.memory.buffer,100,1)[0]]);},
  worker_oracle_sample(){new Uint32Array(this.memory.buffer,2700,16).fill(1);return 2700;}
};
const commanders=[2,1].map(id=>({mode:'commander',hidden:8,generation:1,version:id,weights:Array(284).fill(id)}));
const result=trainOracle(mock,{settings:defaults(ex),seed:13,games:16,commanders},()=>alloc++);
assert.equal(new Set(calls.map(([map])=>map)).size,16);
assert.equal(alloc,16);
assert.ok(calls.slice(0,12).every(([,id])=>id!==2));
assert.ok(calls.slice(12).every(([,id])=>id===2));
assert.equal(result.holdout,'Atlas v2');
assert.equal(result.validation.total,32);
console.log('Oracle labels, sighting memory, postgame comparison, unseen maps and commander holdout passed.');
