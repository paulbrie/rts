import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
const cfg={scenario:0,evalTicks:900,wArmorKill:0,wDamage:0,wSurvival:0,wResupply:0,wZoneScore:0,wStandoff:0};
let message;
globalThis.self={postMessage:m=>{message=m}};
await import('../web/src/train-worker.js');
await self.onmessage({data:{type:'init',module:sim.wasmModule,settings:sim.preset.data}});
for(const wCapture of [0,37]){
  await self.onmessage({data:{type:'eval',idx:0,mode:'infantry',weights:new Float32Array(330),seedLo:41,seedHi:0,cfg:{...cfg,wCapture},hiddenSize:12}});
  assert.equal(message.result[13],wCapture);
  assert.equal(message.result[0],wCapture);
}
console.log('Zone capture bonus awarded exactly once in worker evaluation.');
