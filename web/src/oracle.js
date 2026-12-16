import {actualMix,doctrines,predict,unknown,validModel} from './oracle-model.js';
import starter from './oracle-starter.js';

const byId=id=>document.getElementById('oracle-'+id);
const names=[...doctrines,'Unknown'];
const percent=x=>Math.round(100*x)+'%';
const rate=stat=>stat.total?percent(stat.correct/stat.total):'—';
const clock=t=>[Math.floor(t/60),t%60].map(n=>String(n).padStart(2,'0')).join(':');
const sides=['Blue','Red'];
function node(tag,text='',cls=''){
  const el=document.createElement(tag);
  el.textContent=text;
  el.className=cls;
  return el;
}

export function createObserver(sim){
  let lastTick=-1,seed,lastSecond=-1,finished=false;
  const history=[[],[]];
  return function sample(hud,model,force=false){
    const current=sim.exports.sim_match_seed(),seconds=Math.floor(hud.tickCount/60);
    if(seed!==current||hud.tickCount<lastTick||force){
      seed=current;
      lastSecond=-1;
      finished=false;
      for(const series of history)series.length=0;
    }
    lastTick=hud.tickCount;
    if(finished || (lastSecond===seconds && hud.winner<0))return;
    lastSecond=seconds;
    // Only aggregate team sightings are available to the classifier.
    const ptr=sim.exports.sim_oracle_counts();
    const counts=new Uint32Array(sim.exports.memory.buffer,ptr,16);
    const estimates=sides.map((_,side)=>{
      const result=predict(model.weights,counts.subarray(side*8,side*8+8));
      const series=history[side];
      series.push([seconds,result.n>=3?result.confidence:null]);
      while(series[0][0]<seconds-120)series.shift();
      return {...result,series};
    });
    let actual;
    if(hud.winner>=0){
      finished=true;
      const teams=[Array(8).fill(0),Array(8).fill(0)];
      const len=sim.exports.sim_records_len();
      const rows=new Float32Array(sim.exports.memory.buffer,sim.exports.sim_records_ptr(),7*len);
      for(let j=0;j<rows.length;j+=7)teams[rows[j+1]][rows[j+2]]++;
      actual=teams.map(actualMix);
    }
    return {seconds,estimates,actual};
  };
}

function mountEstimate(side){
  const card=node('article','',side?'oracle-red':'oracle-blue');
  const title=node('strong',sides[side]+' reads '+sides[1-side]);
  const label=node('b'),note=node('small');
  const chart=node('canvas');
  chart.width=360;chart.height=54;
  chart.title='Top probability over the last two minutes, from 0% to 100%';
  chart.setAttribute('aria-label',title.textContent+' · confidence history');
  card.append(title,label,note,chart);
  const bars=doctrines.map(name=>{
    const line=node('div','','oracle-prob'),bar=node('i'),value=node('span');
    line.append(node('span',name.replace('-heavy','')),bar,value);
    card.append(line);
    return {line,bar,value};
  });
  byId('estimates').append(card);
  return ({probs,n,label:top,confidence,series},seconds)=>{
    label.textContent=names[top]+(top===unknown?'':' · '+percent(confidence));
    note.textContent=n+' unique '+(n===1?'sighting':'sightings');
    bars.forEach(({line,bar,value},i)=>{
      line.classList.toggle('top',i===top);
      bar.style.setProperty('--p',n>=3?percent(probs[i]):'0%');
      value.textContent=n>=3?percent(probs[i]):'—';
    });
    const ctx=chart.getContext('2d');
    ctx.clearRect(0,0,360,54);
    ctx.fillStyle='#30435a';
    for(const y of [2,27,52])ctx.fillRect(0,y,360,1);
    ctx.strokeStyle=side?'#ff9996':'#77d3ff';
    ctx.lineWidth=3;
    ctx.beginPath();
    for(const [t,p] of series){
      if(p!==null)ctx.lineTo(360-(seconds-t)*360/Math.min(120,Math.max(1,seconds)),52-50*p);
    }
    ctx.stroke();
  };
}

function table(parent,rows,diagonal=false){
  const table=node('table');
  rows.forEach((row,i)=>{
    const line=table.insertRow();
    row.forEach((v,j)=>{
      const cell=node(i&&j?'td':'th',String(v));
      if(diagonal&&i>0&&i===j)cell.className='correct';
      if(diagonal&&j>0)cell.title='Predicted '+names[j-1];
      line.append(cell);
    });
  });
  parent.replaceChildren(table);
}
function displayMetrics({training,validation,games,testGames,holdout}){
  byId('split').textContent=(games-testGames)+' training · '+testGames+' validation maps';
  table(byId('accuracy'),[
    ['Time','Training','Validation','Answered'],
    ...validation.times.map((s,i)=>[s.seconds+'s',rate(training.times[i]),rate(s),s.known+' / '+s.total]),
    ['All',rate(training),rate(validation),validation.times.reduce((n,s)=>n+s.known,0)+' / '+validation.total]
  ]);
  byId('test').textContent=(holdout?'Held-out commander · '+holdout:'Scripted commanders · unseen maps')+
    ' · '+validation.correct+' of '+validation.total+' estimates correct.';
  table(byId('matrix'),[
    ['Actual','Bal','Arm','Air','Inf','Art','Sup','AA','Str','?'],
    ...validation.matrix.map((r,i)=>[doctrines[i].replace('-heavy',''),...r])
  ],true);
}

export function createOracle(sim,library){
  const drawer=document.getElementById('nn-lab-drawer');
  const tab=byId('tab'),panel=byId('panel'),version=byId('version'),status=byId('status');
  const games=byId('games'),train=byId('train'),progress=byId('progress');
  const key='frontier_oracle_v1_'+sim.preset.id;
  const sample=createObserver(sim);
  const cards=[mountEstimate(0),mountEstimate(1)];
  let versions=[starter],selected=0,worker=null,last=null;
  try{
    const stored=JSON.parse(localStorage.getItem(key));
    if(stored?.models?.every(validModel)){
      versions.push(...stored.models);
      if(Number.isInteger(stored.selected)&&versions[stored.selected])selected=stored.selected;
    }
  }catch{}
  function persist(){
    try{
      localStorage.setItem(key,JSON.stringify({selected,models:versions.slice(1)}));
      return true;
    }catch{
      status.textContent='Browser storage is full or unavailable. This selection lasts until reload.';
      return false;
    }
  }
  function refresh(){
    version.replaceChildren(...versions.map((m,i)=>new Option(
      (i?'Oracle v'+i:'Starter')+' · '+rate(m.validation)+' validation',i)).reverse());
    version.value=String(selected);
    displayMetrics(versions[selected]);
  }
  function render(){
    if(!last||panel.hidden||drawer.hidden)return;
    byId('clock').textContent=clock(last.seconds);
    last.estimates.forEach((result,i)=>cards[i](result,last.seconds));
  }
  function tick(hud,force=false){
    const next=sample(hud,versions[selected],force);
    if(!next)return;
    last=next;
    if(next.actual){
      const summary=next.estimates.map((r,i)=>sides[1-i]+' · '+names[r.label]+' → '+names[next.actual[1-i]]).join('\n');
      for(const el of [byId('last'),byId('result')]){
        el.hidden=false;
        el.textContent=(selected?'Oracle v'+selected:'Oracle starter')+' · estimate → actual deployments\n'+summary;
      }
    }
    render();
  }
  function activate(open){
    drawer.classList.toggle('oracle-view',open);
    panel.hidden=!open;
    tab.classList.toggle('active',open);
    tab.setAttribute('aria-selected',String(open));
    if(open)render();
  }
  tab.onclick=()=>activate(true);
  function choose(i){
    selected=i;
    refresh();
    persist();
    tick(sim.readHud(),true);
  }
  version.onchange=()=>choose(Number(version.value));
  function finish(message){
    worker?.terminate();
    worker=null;
    status.textContent=message;
    train.textContent='Train new version';
    tab.querySelector('small').textContent='LIVE';
    progress.hidden=true;
    games.disabled=false;
  }
  train.onclick=()=>{
    if(worker){finish('Training stopped. The previous version is unchanged.');return;}
    try{
      const run=new Worker(new URL('./oracle-worker.js',import.meta.url),{type:'module'});
      worker=run;
      games.disabled=true;
      train.textContent='Stop training';
      progress.max=Number(games.value);
      progress.value=0;
      progress.hidden=false;
      tab.querySelector('small').textContent='TRAIN';
      status.textContent='Generating labelled matches in one worker…';
      run.onmessage=({data})=>{
        if(run!==worker)return;
        if(data.error)return finish(data.error);
        if(data.progress){
          const {test,done,games}=data.progress;
          progress.value=done;
          status.textContent=(test?'Validation':'Training')+' maps · '+done+' of '+games+' matches complete';
          return;
        }
        if(!validModel(data.model))return finish('Invalid model. Your active version is unchanged.');
        versions.push(data.model);
        finish('Oracle v'+(versions.length-1)+' saved in this browser and selected.');
        choose(versions.length-1);
      };
      run.onerror=e=>{if(run===worker)finish(e.message||'Oracle worker unavailable.');};
      run.postMessage({module:sim.wasmModule,settings:sim.preset.data,games:Number(games.value),
        seed:crypto.getRandomValues(new Uint32Array(1))[0],commanders:library.filter(n=>n.mode==='commander')});
    }catch(e){finish(e.message);}
  };
  refresh();
  status.textContent='New versions are saved in this browser for the current preset.';
  return {activate,tick,render,get active(){return !panel.hidden;}};
}
