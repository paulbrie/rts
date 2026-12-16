import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {openSettings} from '../settings-db.mjs';
import {defaults,validate,upgradeMissileSettings} from '../web/src/settings-schema.js';
import {loadSimWasm} from '../web/src/wasm-bridge.js';

const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const initial=defaults((await WebAssembly.instantiate(bytes)).instance.exports);
const dir=mkdtempSync(tmpdir()+'/frontier-');
const file=dir+'/test.sqlite';
const legacy=structuredClone(initial);
Object.assign(legacy[3],{airRange:225,airDamage:48});
let store=openSettings(file,legacy);
const oldId=store.read().active;
store.close();
store=openSettings(file,initial);
try {
  assert.equal(store.read().active,oldId);
  assert.equal(store.read().versions.length,1);
  assert.equal(store.read().versions[0].data[3].airRange,0);
  assert.equal(store.read().versions[0].data[3].airDamage,0);
  const data=structuredClone(initial);
  assert.equal(data[5].interceptionPercent,20);
  delete data[5].interceptionPercent;
  assert.equal(upgradeMissileSettings(data)[5].interceptionPercent,20);
  for(const value of [-1,101,0.5,NaN]){
    data[5].interceptionPercent=value;
    assert.throws(()=>validate(data),/Artillery interception chance/);
  }
  for(const value of [0,100,35]){
    data[5].interceptionPercent=value;
    validate(upgradeMissileSettings(data));
  }
  data[7].start=420;
  data[4].speed=9;
  assert.equal(data[0].pulseAmmo,1000);
  data[0].pulseAmmo=777;
  data[1].pulseAmmo=55;
  assert.equal(initial[1].echoAmmo,4);
  assert.equal(initial[1].missileDamage,240);
  delete data[1].missileDamage;
  assert.equal(upgradeMissileSettings(data)[1].missileDamage,240);
  for(const value of [-1,1001,NaN]){
    data[1].missileDamage=value;
    assert.throws(()=>validate(data),/Missile damage/);
  }
  data[1].missileDamage=310;
  for(const value of [1,2.5,5,8]){
    data[1].echoAmmo=value;
    assert.throws(()=>validate(data),/Air-to-ground missiles/);
  }
  assert.equal(upgradeMissileSettings(data)[1].echoAmmo,4);
  for(const cap of [2,4,3]){
    data[1].echoAmmo=cap;
    validate(data);
  }
  assert.equal(data[2].verticalSpeed,8);
  assert.equal(data[2].unloadTime,2);
  data[2].verticalSpeed=4.5;
  data[2].unloadTime=3.25;
  const save={action:'save',data,parent:null,name:'Custom',apply:true};
  assert.throws(()=>store.write({...save,name:'default'}));
  assert.throws(()=>store.write({...save,data:[]}));
  const {id}=store.write(save);
  assert.throws(()=>store.write(save));
  const next=store.write({...save,parent:id,data:initial});
  assert.equal(store.read().active,next.id);
  store.write({action:'apply',id});
  store.write({action:'run',id,run:crypto.randomUUID(),mode:'commander',generation:7,score:40,config:{}});
  store.close();
  store=openSettings(file,initial);
  const state=store.read();
  assert.equal(state.active,id);
  assert.equal(state.runs[0].revision,id);
  const preset=state.versions.find(v=>v.id===id);
  const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'),preset);
  assert.equal(sim.readHud().reqBlue,420);
  assert.equal(sim.exports.sim_setting(4,3,NaN),9);
  assert.equal(sim.exports.sim_setting(5,17,NaN),35);
  assert.equal(sim.exports.sim_setting(0,17,NaN),777);
  assert.equal(sim.exports.sim_setting(1,17,NaN),55);
  assert.equal(sim.exports.sim_setting(1,18,NaN),3);
  assert.equal(sim.exports.sim_setting(1,19,NaN),310);
  assert.equal(sim.exports.sim_setting(1,10,NaN),initial[1].groundDamage);
  const views=sim.views();
  const helis=Array.from({length:sim.readHud().renderUnitTotal},(_,i)=>i*16)
    .filter(o=>views.units[o+8]===1);
  assert.ok(helis.length);
  for(const o of helis)assert.equal(views.extraAmmo[views.units[o+12]*2+1],3);
  assert.equal(sim.exports.sim_setting(1,18,1),2);
  assert.equal(sim.exports.sim_setting(1,18,8),4);
  assert.equal(sim.exports.sim_setting(1,18,3),3);
  assert.equal(sim.exports.sim_setting(2,17,NaN),4.5);
  assert.equal(sim.exports.sim_setting(2,18,NaN),3.25);
  assert.ok(sim.views().extraAmmo.includes(777));
  sim.init(42);
  assert.equal(sim.readHud().reqBlue,420);
  console.log('SQLite persistence, validation, rollback, run history and WASM configuration passed.');
} finally {
  store.close();
  rmSync(dir,{recursive:true});
}
