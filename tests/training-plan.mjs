import assert from 'node:assert/strict';
import {trainingPlan} from '../web/src/training-plan.js';
import {validControls} from '../web/src/interface-actions.js';
for(const invalid of [0,-1,1.2,10001,NaN])assert.throws(()=>trainingPlan(invalid));
for(const total of [1,10,100,101,250,500,10000]){
  const plan=trainingPlan(total);
  let reports=0;
  for(let i=1;i<=total;i++){
    assert.equal(plan.status().batch,Math.ceil(i/100));
    if(plan.commit())reports++;
    assert.equal(plan.status().remaining,total-i);
  }
  assert.equal(reports,Math.ceil(total/100));
  assert.throws(()=>plan.commit());
}
assert.ok(validControls({training:{mode:'attack-heli',generations:500}}));
console.log('Training limits, partial batches, report counts and 500-generation control passed');
