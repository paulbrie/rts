// Oracle sees only cumulative, distinct opponent sightings by game unit kind.
export const doctrines=['Balanced','Armor-heavy','Air-heavy','Infantry-heavy','Artillery-heavy','Support-heavy','AA-heavy','Stryker-heavy'];
export const horizons=[30,60,120,180];
export const unknown=doctrines.length;
const inputs=9, hidden=12, outputs=doctrines.length;
const offset=(inputs+1)*hidden;
const size=offset+(hidden+1)*outputs;
const sum=a=>a.reduce((s,v)=>s+v,0);

export function actualMix(counts){
  const total=sum(counts);
  if(total<3)return unknown;
  const groups=[counts[0],counts[1]+counts[2],counts[3],counts[6],counts[4],counts[5],counts[7]];
  const max=Math.max(...groups);
  return max>=.4*total && groups.indexOf(max)===groups.lastIndexOf(max) ? groups.indexOf(max)+1 : 0;
}

export function randomSource(seed){
  let x=seed>>>0 || 1;
  return ()=>{ x^=x<<13; x^=x>>>17; x^=x<<5; return (x>>>0)/4294967296; };
}
export function shuffle(a,rand){
  for(let i=a.length-1;i>0;i--){
    const j=Math.floor(rand()*(i+1));
    [a[i],a[j]]=[a[j],a[i]];
  }
  return a;
}

function forward(w,counts){
  const n=sum(counts);
  const x=Array.from(counts,v=>v/Math.max(n,1));
  x.push(Math.min(1,n/10));
  const h=[],p=[];
  for(let j=0;j<hidden;j++){
    const base=j*(inputs+1);
    let z=w[base+inputs];
    for(let i=0;i<inputs;i++)z+=w[base+i]*x[i];
    h.push(Math.tanh(z));
  }
  for(let k=0;k<outputs;k++){
    const base=offset+k*(hidden+1);
    let z=w[base+hidden];
    for(let j=0;j<hidden;j++)z+=w[base+j]*h[j];
    p.push(z);
  }
  const high=Math.max(...p);
  // Soften the distribution for small samples, where one sighting can
  // change the leading class. Use the same temperature during fitting.
  const temperature=1+Math.max(0,7-n)*.4;
  const exp=p.map(v=>Math.exp((v-high)/temperature)),denom=sum(exp);
  return {x,h,temperature,p:exp.map(v=>v/denom)};
}

export function predict(weights,counts){
  const n=sum(counts);
  if(!n)return {n,probs:Array(outputs).fill(0),confidence:0,label:unknown};
  const probs=forward(weights,counts).p;
  const confidence=Math.max(...probs);
  return {n,probs,confidence,label:n<3||confidence<.45?unknown:probs.indexOf(confidence)};
}

// All samples from a single match stay together. Unknown counts as an
// unanswered prediction, including when no units are visible at a checkpoint.
export function evaluate(weights,rows){
  const matrix=Array.from({length:outputs},()=>Array(outputs+1).fill(0));
  const times=horizons.map(seconds=>({seconds,correct:0,total:0,known:0}));
  for(const {counts,label,seconds} of rows){
    const guess=predict(weights,counts).label;
    const stat=times[horizons.indexOf(seconds)];
    matrix[label][guess]++;
    stat.total++;
    if(guess===label)stat.correct++;
    if(guess!==unknown)stat.known++;
  }
  return {matrix,times,correct:sum(times.map(s=>s.correct)),total:rows.length};
}

// Ten deployments per side. Each specialist roster contains 4–7 units
// in one group. Balanced examples have fewer than four in every group.
export function roster(label,rand){
  const group=[[],[0],[1,2],[3],[6],[4],[5],[7]][label];
  const count=label?4+Math.floor(rand()*4):0;
  for(;;){
    const counts=Array(8).fill(0),units=[];
    for(let i=0;i<10;i++){
      let k=Math.floor(rand()*8);
      if(i<count)k=group[Math.floor(rand()*group.length)];
      else while(group.includes(k))k=Math.floor(rand()*8);
      counts[k]++;
      units.push(k);
    }
    if(actualMix(counts)===label && (label || Math.max(counts[1]+counts[2],...counts)<4)){
      return shuffle(units,rand).reduce((bits,kind,i)=>bits|(kind<<(i*3)),0);
    }
  }
}

// Supplement partial game sightings with varied, fully observed compositions.
// These are generated independently, never from the validation lineups.
function augment(rand){
  const result=[];
  for(let i=0;i<600;i++){
    const counts=Array(8).fill(0);
    const total=3+Math.floor(14*rand());
    const dominant=Math.floor(rand()*8);
    const copies=Math.floor(total*rand());
    for(let j=0;j<total;j++)counts[j<copies?dominant:Math.floor(rand()*8)]++;
    result.push({counts,label:actualMix(counts)});
  }
  // Cover the 40% boundary evenly across classes. Game scenarios can
  // include many more fully seen teams than a random mix would produce.
  for(let i=0;i<800;i++){
    const label=i%outputs,packed=roster(label,rand),counts=Array(8).fill(0);
    for(let j=0;j<10;j++)counts[(packed>>>(j*3))&7]++;
    result.push({counts,label});
  }
  return result;
}

export function fit(train,validation,seed){
  const rand=randomSource(seed);
  const w=Array.from({length:size},()=>rand()-.5);
  const observed=train.filter(r=>sum(r.counts)>=3);
  if(!observed.length||!validation.length)throw Error('Not enough observations to train Oracle.');
  const examples=[...observed,...augment(rand)];
  // Stochastic gradient descent with softmax cross-entropy and label smoothing.
  for(let epoch=0;epoch<80;epoch++){
    const rate=.09/(1+epoch/24);
    for(const {counts,label} of shuffle(examples,rand)){
      const {x,h,p,temperature}=forward(w,counts);
      const dh=Array(hidden).fill(0);
      for(let k=0;k<outputs;k++){
        const base=offset+k*(hidden+1);
        const delta=rate*((k===label ? .95 : .05/(outputs-1))-p[k])/temperature;
        for(let j=0;j<hidden;j++){
          dh[j]+=delta*w[base+j];
          w[base+j]+=delta*h[j];
        }
        w[base+hidden]+=delta;
      }
      for(let j=0;j<hidden;j++){
        const base=j*(inputs+1),delta=dh[j]*(1-h[j]*h[j]);
        for(let i=0;i<inputs;i++)w[base+i]+=delta*x[i];
        w[base+inputs]+=delta;
      }
    }
  }
  const weights=w.map(Math.fround);
  return {format:1,weights,training:evaluate(weights,train),validation:evaluate(weights,validation)};
}

export function validModel(model){
  return model?.format===1 && Array.isArray(model.weights) && model.weights.length===size &&
    model.weights.every(Number.isFinite) && [model.training,model.validation].every(report=>
      report?.total>0 && report.times?.length===horizons.length && report.matrix?.length===outputs &&
      report.matrix.every(row=>row.length===outputs+1));
}
