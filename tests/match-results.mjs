import assert from 'node:assert/strict';
import {matchResult,createMatchResults} from '../web/src/match-results.js';

const hud={winner:1,winReason:2,scoreBlue:762.9,scoreRed:1000};
const result=matchResult(hud,1000,3);
assert.equal(result.title,'Red victory');
assert.equal(result.reason,'Reached 1,000 victory points');
assert.equal(result.red,'1,000');
assert.equal(result.blue,'762');
assert.equal(result.split,100*762/1762);
for(const count of [3,5,7]){
  const win=matchResult({...hud,winner:0,winReason:1},1000,count);
  assert.equal(win.title,'Blue victory');
  assert.equal(win.reason,'Captured all '+count+' zones');
}
const draw=matchResult({winner:2,winReason:3,scoreBlue:0,scoreRed:0},1000,5);
assert.equal(draw.title,'Draw');
assert.equal(draw.reason,'Time limit reached');
assert.equal(draw.empty,true);
assert.ok(Number.isFinite(draw.split));

const dialog={open:false,showModal(){this.open=true;},close(){this.open=false;},dataset:{}};
const review={hidden:true},elements={
  'victory-overlay':dialog,'review-match':review,'result-bar':{style:{setProperty(){}},classList:{toggle(){}}}
};
let inspecting=false,paused=false;
globalThis.document={
  getElementById:id=>elements[id]??={},
  querySelector:selector=>{
    assert.equal(selector,'dialog[open]:not(#victory-overlay)');
    return inspecting;
  }
};
const results=createMatchResults({update(_,pause){paused=pause;},reset(){}},1000,3);
const refresh=()=>results.update(hud,0,'12:05');
refresh();
assert.ok(dialog.open&&!paused);
assert.equal(elements['victory-time'].textContent,'12:05');
inspecting=true;
refresh();
assert.ok(paused);
inspecting=false;
elements['dismiss-results'].onclick();
refresh();
assert.ok(paused&&!dialog.open&&!review.hidden);
review.onclick();
refresh();
assert.ok(dialog.open&&!paused);
results.update({winner:-1},1,'00:00');
assert.ok(!dialog.open&&review.hidden);
console.log('Scores, victory conditions, review and restart transitions passed.');
