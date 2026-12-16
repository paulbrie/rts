import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {examSeed,initialSeed,mapUrl,parseSeed,previewWorld,randomSeed} from '../web/src/map-picker.js';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {createSimulationLog} from '../web/src/simulation-export.js';

const max=0xffffffff;
for(const seed of [0,1,42,43,2147483648,max]){
  assert.equal(parseSeed(' '+seed+' '),seed);
  assert.equal(initialSeed('?map=2&seed='+seed),seed);
  assert.notEqual(randomSeed(seed),seed);
}
for(const invalid of ['',null,'-1','2.5','4294967296','1e7','123abc'])assert.throws(()=>parseSeed(invalid));
const url=mapUrl('http://localhost/?view=test&map=1#top',3,0);
assert.equal(url.href,'http://localhost/?view=test&map=3&seed=0#top');
assert.deepEqual(examSeed('commander',0,null),{seedLo:(0xc00d0000+0x9e3779b9)>>>0,seedHi:1});
assert.deepEqual(examSeed('tank',4,null),{seedLo:(0xe4a10000+5*0x9e3779b9)>>>0,seedHi:5});
assert.deepEqual(examSeed('tank',0,0),{seedLo:0,seedHi:0});
assert.deepEqual(examSeed('commander',4,max-1),{seedLo:2,seedHi:0});

for(const km of [1,2,3]){
  const bytes=await readFile(new URL('../web/sim'+(km===1?'':'-'+km)+'.wasm',import.meta.url));
  const module=await WebAssembly.compile(bytes);
  const {exports:ex}=await WebAssembly.instantiate(module,{});
  const data=(ptr,len)=>new Float32Array(ex.memory.buffer,ptr,len);
  let previous;
  for(const seed of [0,1,424242,424243,max,0]){
    const preview=await previewWorld(module,km,seed);
    if(previous){
      assert.equal(ex.sim_match_seed()>>>0,previous.seed);
      assert.notDeepEqual(preview.forests,previous.forests);
    }
    ex.sim_init(seed);
    assert.equal(ex.sim_match_seed()>>>0,seed);
    assert.deepEqual(preview.forests,data(ex.sim_forests_ptr(),ex.sim_forests_len()*3));
    assert.deepEqual(preview.objects,data(ex.sim_obstacles_ptr(),ex.sim_obstacles_len()*8));
    assert.deepEqual(preview.zones,data(ex.sim_render_zones_ptr(),(km*2+1)*8));
    previous={seed,forests:preview.forests};
  }
  if(km===1){
    const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'),undefined,max);
    const log=createSimulationLog(sim);
    const initial=log.exportData();
    assert.equal(initial.seed,max);
    sim.step(200);
    log.record(sim.readHud());
    sim.init(max);
    const replay=log.exportData();
    assert.deepEqual(replay.samples,initial.samples);
    assert.deepEqual(replay.obstacles,initial.obstacles);
    assert.equal(replay.seed,max);
  }
}
console.log('Seed validation, URLs, exam sequences, isolated previews and same-map restart passed.');
