import assert from 'node:assert/strict';
import {createDestruction,BLAST_STRIDE} from '../web/src/destruction.js';
import {UNIT_STRIDE_FLOATS} from '../web/src/wasm-bridge.js';
import {BLAST_SHADER} from '../web/src/shaders.js';
assert.ok(BLAST_SHADER.includes('fn cloudNoise'));
const blast=createDestruction();
const w=new Float32Array(UNIT_STRIDE_FLOATS);
function sample(kind,age,impact=age){
  w[8]=kind;w[11]=age;w[6]=impact;
  const n=blast.update(w);
  const data=blast.data.slice(0,n*BLAST_STRIDE);
  assert.ok(data.every(Number.isFinite));
  return data;
}
for(let k=0;k<8;k++){
  const first=sample(k,.32);
  assert.ok(first.length);
  const types=first.filter((_,i)=>i%BLAST_STRIDE===7);
  assert.equal(types.includes(3),k!==3);
  assert.ok(types.includes(1));
  sample(k,1.5);
  assert.deepEqual(sample(k,.32),first);
  assert.equal(sample(k,6).length,0);
}
assert.ok(!sample(1,.3,-2).filter((_,i)=>i%BLAST_STRIDE===7).includes(1));
assert.ok(sample(1,2.6,.3).filter((_,i)=>i%BLAST_STRIDE===7).includes(1));
assert.equal(blast.update(new Float32Array()),0);
assert.ok(blast.lights.every(v=>v===0));
assert.ok(blast.update(new Float32Array(256*UNIT_STRIDE_FLOATS))<=blast.data.length/BLAST_STRIDE);
console.log('Eight unit profiles, replay, touchdown, cleanup and capacity passed.');
const empty=new Float32Array();
const impacts=new Float32Array([10,3,15,8,.31]);
const n=blast.update(empty,impacts);
assert.ok(n>100 && blast.lights[3]>0);
const types=blast.data.slice(0,n*BLAST_STRIDE).filter((_,i)=>i%BLAST_STRIDE===7);
for(const type of [0,1,2,3,4,5])assert.ok(types.includes(type));
impacts[4]=4;
assert.equal(blast.update(empty,impacts),0);
console.log('Ground explosion, dust, sparks, fragments, lighting and fade passed.');
