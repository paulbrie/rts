import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadSimWasm} from '../web/src/wasm-bridge.js';
import {liveUnits} from '../web/src/unit-roster.js';
const bytes=readFileSync(new URL('../web/sim.wasm',import.meta.url));
const sim=await loadSimWasm('data:application/wasm;base64,'+bytes.toString('base64'));
sim.init(21);
sim.setFogEnabled(false);
sim.step(1);
const teams=liveUnits(sim);
for(const team of teams){
  assert.ok(team.length);
  for(const u of team){
    assert.ok(u.hp>0 && u.hp<=u.max);
    assert.equal(u.pools.length,[2,3][u.kind]??1);
    for(const [,n,max] of u.pools)assert.ok(n>=0 && n<=max);
  }
}
sim.selectUnit(teams[0][0].id,false);
sim.setFogEnabled(true);
sim.step(1);
const [blue,red]=liveUnits(sim);
const hud=sim.readHud(),unit=blue.find(u=>u.id===hud.selectedPrimaryId);
assert.equal(unit.hp,hud.selectedHp);
assert.equal(unit.pools[0][1],hud.selectedAmmo);
assert.equal(red.length,0);
console.log('Live roster totals, ammo pools, inspector and visibility passed');
