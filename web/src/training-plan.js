// Count committed generations only. A cancelled worker never advances the plan.
export function trainingPlan(total){
  if(!Number.isInteger(total)||total<1||total>10000)throw Error('Choose 1–10,000 generations.');
  let completed=0;
  return {
    status(){
      return {total,completed,remaining:total-completed,batches:Math.ceil(total/100),
        batch:Math.min(Math.floor(completed/100)+1,Math.ceil(total/100))};
    },
    commit(){
      if(completed===total)throw Error('Plan already finished');
      completed++;
      return completed===total||completed%100===0;
    }
  };
}
