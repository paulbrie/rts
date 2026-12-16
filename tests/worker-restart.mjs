import assert from 'node:assert/strict';
import {createWorkerPool} from '../web/src/worker-pool.js';
const workers=[];
globalThis.Worker=class {
  constructor(){workers.push(this)}
  terminate(){this.stopped=true}
  postMessage(msg){
    if(msg.type==='init')queueMicrotask(()=>this.onmessage?.({data:{type:'ready'}}));
    else this.job=msg;
  }
  send(type){this.onmessage({data:{...this.job,type,error:'evaluation failed'}})}
};
const pool=createWorkerPool(null,null);
pool.resize(1);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
await tick();
const submit=()=>pool.enqueue({weights:new Float32Array(12)});
const old=submit();
pool.cancelAll();
await assert.rejects(old,/Cancelled/);
assert.equal(workers[0].stopped,true);
const next=submit();
await tick();
workers.at(-1).send('error');
await tick();
workers.at(-1).send('result');
assert.equal((await next).epoch,pool.getEpoch());
const failed=submit();
workers.at(-1).send('error');
await tick();
workers.at(-1).send('error');
await assert.rejects(failed,/evaluation failed/);
await tick();
assert.equal(pool.getStats().busyCount,0);
console.log('Busy cancellation, fresh start and bounded error recovery passed.');
