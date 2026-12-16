import assert from 'node:assert/strict';
import {trainingStore,resetKey} from '../web/src/training-store.js';
import {networkModes} from '../web/src/network-library.js';
const items=new Map();
const storage={
  get length(){return items.size;},
  key:i=>Array.from(items.keys())[i],
  getItem:k=>items.get(k)??null,
  setItem:(k,v)=>items.set(k,v),
  removeItem:k=>items.delete(k),
};
const a=trainingStore(storage,1),b=trainingStore(storage,17);
const other=['frontier_nn_ui_v1','frontier_oracle_v1_1','frontier_matchup_v1_17','frontier_reports_v1_17'];
for(const k of other)storage.setItem(k,'preserved');
for(const scope of [a,b])for(const mode of networkModes){
  const cfg={wCapture:42,hiddenSize:8,tuning:{rate:.23,sigma:.34}};
  storage.setItem(scope.key(mode),JSON.stringify({weights:[1],generation:34,history:[1],cfg,examLineup:{}}));
}
const old=b.key('commander');
a.reset();
assert.ok(storage.getItem(resetKey));
assert.equal(storage.getItem(old),null);
storage.setItem(old,'legacy tab wrote an old snapshot');
b.sync();
for(const scope of [a,b])for(const mode of networkModes){
  const snap=JSON.parse(storage.getItem(scope.key(mode)));
  assert.deepEqual(snap,{generation:0,cfg:{wCapture:42,hiddenSize:8,mutationRate:.23,mutationSigma:.34}});
}
const first=a.epoch;
b.reset();
a.sync();
assert.notEqual(a.epoch,first);
for(const k of other)assert.equal(storage.getItem(k),'preserved');
const save=storage.setItem;
storage.setItem=(k,v)=>{if(k===resetKey)throw Error('Quota');save(k,v);};
const before=new Map(items);
assert.throws(()=>a.reset(),/Quota/);
assert.deepEqual(items,before);
console.log('All population resets, preserved settings, stale tabs and failed-write rollback passed.');
