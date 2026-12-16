import {parseSeed} from './map-picker.js';
import {MAP_KM, NUM_ZONES} from './battlefield.js';
import {UNIT_COSTS} from './wasm-bridge.js';
import {networkModes,networkNames,pilotModes,upgradeNetwork,validateNetwork,networkLabel} from './network-library.js';

const sides=['Blue','Red'];
const labels=['Commander','Tank','Attack heli','Transport','Infantry','Support','Mobile AA','Artillery','Stryker'];
const minimumRows=3;

function teamSize(draft){
  const size=draft[0]?.size??1;
  if(![1,2,3].includes(size))throw Error('Choose one to three commanders per side.');
  return size;
}
const teamLabel=n=>n+'v'+n;
function opponentSummary(red){
  const extras=[...(red.partners??[]),...pilotModes.map(m=>red[m])];
  const count=extras.filter(n=>typeof n==='object').length;
  return (red.commander.label||'Scripted')+(count?' + '+count+' NN':'');
}
function partnerFields(draft){
  return ['commander2','commander3'].slice(0,teamSize(draft)-1);
}

export function resolveMatchup(draft,library){
  return sides.map((side,f)=>{
    const firstBuy=draft[f]?.firstBuy??'auto';
    if(firstBuy!=='auto'&&!pilotModes.includes(firstBuy))throw Error(side+' first purchase unavailable');
    const alwaysOne=Array.from({length:minimumRows},(_,row)=>draft[f]?.alwaysOne?.[row]??'off');
    const active=alwaysOne.filter(m=>m!=='off');
    if(active.some(m=>!pilotModes.includes(m))||new Set(active).size!==active.length)
      throw Error('Choose distinct unit types for '+side+' Always 1 rows.');
    function resolve(mode,field=mode){
      const id=draft[f]?.[field] ?? (mode==='commander'?'script':'team');
      if(id==='script'||(id==='team' && mode!=='commander'))return id;
      // Unsaved commander champions are frozen at selection, even during training.
      const saved=mode==='commander' && id.mode===mode && id.id==null
        ? id : library.find(n=>n.mode===mode && n.id===Number(id));
      if(!saved)throw Error(side+' '+networkNames[mode]+' version unavailable');
      const network=upgradeNetwork(saved);
      validateNetwork(network);
      return network;
    }
    const team=Object.fromEntries(networkModes.map(mode=>[mode,resolve(mode)]));
    if(teamSize(draft)>1)team.partners=partnerFields(draft).map(key=>resolve('commander',key));
    return {...team,firstBuy,alwaysOne};
  });
}

export function applyMatchup(sim,teams){
  const ex=sim.exports;
  ex.sim_matchup(teams?1:0);
  sim.matchup=null;
  if(teams)sim.matchup=loadTeams(ex,teams,ex.sim_team_network);
}

export function applyWorkerMatchup(ex,teams){
  ex.worker_matchup(teams?1:0);
  if(teams)loadTeams(ex,teams,ex.worker_team_network,true);
}

function metadata({id,version,name,generation}){
  return {id,version,name,generation};
}

// Keep historical export samples immutable and leave unrelated live orders intact.
export function switchCommander(sim,side,choice,seat=0){
  const ex=sim.exports;
  if(side!==0 && side!==1)throw Error('Unknown side');
  if(!Number.isInteger(seat)||seat<0||seat>(sim.matchup?.[side]?.partners?.length??0))throw Error('Invalid commander slot');
  if(choice!=='script'){
    validateNetwork(choice);
    if(choice.mode!=='commander')throw Error('Expected a commander network');
  }
  const ptr=ex.sim_switch_commander(side+2*seat,choice==='script'?0:choice.hidden);
  if(choice!=='script'){
    if(!ptr)throw Error('Unable to load commander');
    new Float32Array(ex.memory.buffer,ptr,choice.weights.length).set(choice.weights);
  }
  const teams=sim.matchup ?? resolveMatchup([{},{}],[]);
  const next=choice==='script'?choice:metadata(choice);
  sim.matchup=teams.map((team,f)=>{
    if(f!==side)return team;
    return seat?{...team,partners:team.partners.map((n,i)=>i===seat-1?next:n)}:{...team,commander:next};
  });
}

function loadTeams(ex,teams,setNetwork,worker=false){
  const count=1+(teams[0].partners?.length??0);
  if(count>1)ex.sim_team_size(worker?1:0,count);
  return teams.map((team,f)=>{
    const {firstBuy='auto',alwaysOne=[]}=team;
    if(firstBuy!=='auto')ex.sim_first_buy(worker?1:0,f,pilotModes.indexOf(firstBuy));
    alwaysOne.forEach((mode,row)=>{
      if(mode!=='off')ex.sim_always_one(worker?1:0,f,row,pilotModes.indexOf(mode));
    });
    function load(mode,choice,seat=0){
      if(choice==='team')return 'team';
      const slot=mode==='commander'?pilotModes.length+seat:pilotModes.indexOf(mode);
      const ptr=setNetwork(f,slot,choice==='script'?0:choice.hidden);
      if(choice==='script')return 'script';
      if(!ptr)throw Error('Unable to load '+networkNames[mode]);
      new Float32Array(ex.memory.buffer,ptr,choice.weights.length).set(choice.weights);
      return metadata(choice);
    }
    const controllers=Object.fromEntries(networkModes.map(m=>[m,load(m,team[m])]));
    if(team.partners)controllers.partners=team.partners.map((n,i)=>load('commander',n,i+1));
    return {...controllers,firstBuy,alwaysOne};
  });
}

export function createMatchup(sim,library,start,stop,mapPicker){
  const key='frontier_matchup_v1_'+sim.preset.id;
  const liveKey=key+'_live';
  let draft=[{},{}], active=null, live=[{},{}];
  // Pending edits in the Lab must not replace a running matchup on reload.
  try{
    const saved=JSON.parse(localStorage.getItem(liveKey));
    if(Array.isArray(saved) && saved.length===2){
      active=resolveMatchup(saved,library);
      live=saved;
      applyMatchup(sim,active);
    }
  }catch{active=null;}
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(saved)&&saved.length===2&&saved.every(t=>t&&typeof t==='object')) draft=saved;
  } catch {}
  const setup=document.getElementById('match-setup');
  const grid=document.getElementById('match-grid');
  const note=document.getElementById('match-note');
  const end=document.getElementById('match-end');
  const status=document.getElementById('match-status');
  const map=document.getElementById('map-size');
  map.value=String(MAP_KM);
  map.onchange=update;
  function update(){
    end.hidden=!active;
    const resize=Number(map.value)!==MAP_KM;
    const pending=resize||active?.some((team,f)=>teamSize(draft)!==teamSize(live)||
      partnerFields(draft).some(k=>draft[f][k]!==live[f][k])||team.firstBuy!==(draft[f].firstBuy??'auto')||
      team.alwaysOne.some((m,row)=>m!==(draft[f].alwaysOne?.[row]??'off'))||networkModes.some(mode=>{
      const current=team[mode];
      const requested=draft[f][mode]??(mode==='commander'?'script':'team');
      if(typeof requested==='object')return JSON.stringify(current)!==JSON.stringify(requested);
      return String(current.id??current)!==String(requested);
    }));
    status.textContent=teamLabel(teamSize(live))+(pending?' · Draft':active?' · Live':'')+'  ›';
    if(resize){
      note.textContent='The new size applies to the match and training. Exams have their own map settings.';
      return;
    }
    note.textContent=pending?'Start a new match to apply edits. Auto-restart keeps the live lineup.':
      active?'Restart keeps these controllers. Blue AI toggles automatic control.':
      'Team follows the commander. Scripted uses the built-in AI. Save a champion to add its version here.';
  }
  function refresh(){
    renderGrid(grid,draft,library,()=>{
      try {localStorage.setItem(key,JSON.stringify(draft));} catch {}
      update();
    });
    update();
  }
  function setCommander(side,choice,blueLab,seat=0){
    const field=seat?'commander'+(seat+1):'commander';
    const next=structuredClone(live);
    if(blueLab && side===1)next[0].commander=blueLab.id??blueLab;
    next[side][field]=choice;
    const teams=resolveMatchup(next,library);
    switchCommander(sim,side,seat?teams[side].partners[seat-1]:teams[side].commander,seat);
    if(blueLab && side===1){
      sim.matchup[0]={...sim.matchup[0],commander:metadata(blueLab)};
    }
    live=next;
    active=teams;
    draft[side][field]=choice;
    try{
      localStorage.setItem(liveKey,JSON.stringify(live));
      localStorage.setItem(key,JSON.stringify(draft));
    }catch{}
    refresh();
  }
  document.getElementById('match-start').onclick=()=>{
    try{
      const {km:size,seed}=mapPicker.read();
      const teams=resolveMatchup(draft,library);
      const next=structuredClone(draft);
      try{localStorage.setItem(liveKey,JSON.stringify(next));}
      catch{if(size!==MAP_KM)throw Error('Cannot save this lineup for the map change.');}
      active=teams;
      live=next;
      start(size,seed);
      update();
      mapPicker.applied();
    }catch(e){document.getElementById('map-error').textContent=e.message;}
  };
  function clear(){
    if(!active)return;
    active=null;
    live=[{},{}];
    try{localStorage.removeItem(liveKey);}catch{}
    applyMatchup(sim,null);
    update();
    stop();
  }
  end.onclick=()=>{clear();setup.close();};
  refresh();
  return {refresh,clear,setCommander,mapSize:()=>Number(map.value),copyDraft:()=>structuredClone(draft),get active(){return !!active;},apply(){applyMatchup(sim,active);}};
}


function renderGrid(grid,draft,library,save,candidate,locked,exam){
  const prefix=exam?'Exam ':candidate?'Training ':'';
  grid.replaceChildren();
  const size=teamSize(draft);
  const format=document.createElement('label');
  format.className='team-size';
  format.textContent='AI teams';
  const select=document.createElement('select');
  select.setAttribute('aria-label',prefix+'AI teams');
  for(const n of [1,2,3])select.add(new Option(teamLabel(n)+' · '+n+' commander'+(n===1?'':'s')+' per side',n));
  select.value=String(size);
  select.disabled=locked;
  select.onchange=()=>{
    draft[0].size=Number(select.value);
    renderGrid(grid,draft,library,save,candidate,locked,exam);
    save();
  };
  format.append(select);
  grid.append(format);
  if(size>1){
    const hint=document.createElement('small');
    hint.className='team-sharing';
    hint.textContent='Each commander directs its own units. Allies share HQ, credits, purchases and score.';
    grid.append(hint);
  }
  for(const title of ['Role',...sides]){
    const el=document.createElement('strong');
    el.textContent=title;
    el.className='column-'+title;
    grid.append(el);
  }
  const minimumSelects=[[],[]];
  function syncMinimums(f){
    minimumSelects[f].forEach((select,row)=>{
      for(const option of select.options){
        option.disabled=option.value!=='off' && !!draft[f].alwaysOne?.some((m,j)=>m===option.value && j!==row);
      }
    });
  }
  function purchaseRow(row){
    const first=row===undefined;
    const label=document.createElement('span');
    label.textContent=first?'First buy':'Always 1';
    label.title=first?'First automatic purchase, after any starting units':
      'Priority '+(row+1)+' · Replace the last unit of this type when lost';
    grid.append(label);
    sides.forEach((side,f)=>{
      const team=draft[f];
      const select=document.createElement('select');
      select.className=first?'first-buy':'always-one';
      select.setAttribute('aria-label',prefix+side+
        (first?' first buy':' always 1, priority '+(row+1)));
      select.disabled=locked;
      select.add(first?new Option('Auto','auto'):new Option('Off','off'));
      pilotModes.forEach((mode,i)=>{
        const option=new Option(labels[i+1]+' · '+UNIT_COSTS[i]+(mode==='infantry'?' + transport':''),mode);
        option.title=networkNames[mode]+' · '+UNIT_COSTS[i]+' CP';
        if(mode==='infantry')option.title+=' plus transport if no seat is available at HQ. A new Stryker costs '+UNIT_COSTS[7]+' CP.';
        select.add(option);
      });
      if(!first)minimumSelects[f].push(select);
      select.value=first?(team.firstBuy??'auto'):(team.alwaysOne?.[row]??'off');
      function describe(){
        select.title=select.selectedOptions[0]?.title ||
          (first?'Commander chooses the first purchase':'No minimum');
      }
      describe();
      select.onchange=()=>{
        if(first)team.firstBuy=select.value;
        else {
          (team.alwaysOne??=[])[row]=select.value;
          syncMinimums(f);
        }
        describe();
        save();
      };
      grid.append(select);
    });
  }
  purchaseRow();
  for(let row=0;row<minimumRows;row++)purchaseRow(row);
  sides.forEach((_,f)=>syncMinimums(f));
  ['commander',...partnerFields(draft),...pilotModes].forEach(field=>{
    const mode=field.startsWith('commander')?'commander':field;
    const i=networkModes.indexOf(mode);
    const label=document.createElement('span');
    label.textContent=i||size===1?labels[i]:'Cmd '+(field==='commander'?1:field.at(-1));
    grid.append(label);
    sides.forEach((side,f)=>{
      if(f===0 && field===candidate){
        const badge=document.createElement('strong');
        badge.className='training-candidate';
        badge.textContent=badge.title=exam||'Training';
        grid.append(badge);
        return;
      }
      const select=document.createElement('select');
      select.disabled=locked;
      select.setAttribute('aria-label',prefix+side+' '+networkNames[mode]+(mode===field?'':' '+field.at(-1)));
      if(i)select.add(new Option('Team','team'));
      select.add(new Option('Scripted','script'));
      for(const n of library.filter(n=>n.mode===mode)){
        const text=networkLabel(n);
        const option=new Option(text,n.id);
        option.title=text+' · Gen '+n.generation+' · '+n.preset+' v'+n.presetVersion;
        select.add(option);
      }
      const choice=draft[f][field]??(i?'team':'script');
      if(mode==='commander' && choice?.mode===mode){
        select.add(new Option(networkLabel(choice),'snapshot'));
      }
      select.value=choice?.mode===mode?'snapshot':choice;
      if(select.selectedIndex<0)select.add(new Option('Unavailable',draft[f][field],true,true));
      function changed(){
        select.title=select.selectedOptions[0]?.title||select.selectedOptions[0]?.textContent;
        draft[f][field]=select.value==='snapshot'?choice:select.value;
        save();
      }
      select.title=select.selectedOptions[0]?.title||select.selectedOptions[0]?.textContent;
      select.onchange=changed;
      grid.append(select);
    });
  });
}

// The candidate replaces just one Blue slot. Keep its inactive selection
// in the draft so switching roles restores that teammate's saved controller.
export function trainingLineup(draft,library,mode){
  const teams=resolveMatchup([{...draft[0],[mode]:undefined},draft[1]],library);
  const controllers=teams.map(team=>Object.fromEntries(networkModes.map(role=>{
    const n=team[role];
    return [role,typeof n==='string'?n:{id:n.id,label:networkLabel(n)}];
  })));
  controllers[0][mode]='candidate';
  teams.forEach((team,i)=>{
    if(team.partners)controllers[i].partners=team.partners.map(n=>n==='script'?n:{id:n.id,label:networkLabel(n)});
    controllers[i].alwaysOne=team.alwaysOne;
    controllers[i].firstBuy=team.firstBuy;
  });
  const custom=teams.some(team=>team.partners||team.firstBuy!=='auto'||team.alwaysOne.some(m=>m!=='off')||networkModes.some(role=>
    team[role] !== (role==='commander'?'script':'team')));
  return {teams:custom?teams:null,controllers};
}

export function createTrainingMatchup(presetId,library,matchup,onChange){
  const key='frontier_training_matchup_v1_'+presetId;
  const grid=document.getElementById('training-grid');
  const status=document.getElementById('training-status');
  const note=document.getElementById('training-note');
  const copy=document.getElementById('training-copy');
  const reset=document.getElementById('training-reset');
  let draft=[{},{}],mode,locked,custom=false;
  try{
    const saved=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(saved)&&saved.length===2&&saved.every(t=>t&&typeof t==='object'))draft=saved;
  }catch{}
  function snapshot(){return trainingLineup(draft,library,mode);}
  function update(){
    try{
      const {controllers,teams}=snapshot();
      custom=!!teams;
      const red=controllers[1];
      status.textContent=teamLabel(teamSize(draft))+' vs '+opponentSummary(red);
      note.textContent=locked?'Controllers locked for this run. Pause to edit.':
        'Blue '+networkNames[mode]+' uses the candidate. Team follows its commander. '+
        (custom && mode!=='commander'?'Custom lineups use the '+NUM_ZONES+'-zone battle.':'Training uses the selected scenario.');
    }catch(e){
      custom=false;
      status.textContent='Check lineup';
      note.textContent=e.message;
    }
  }
  function save(){
    try{localStorage.setItem(key,JSON.stringify(draft));}catch{}
    update();
    onChange();
  }
  function refresh(role=mode,busy=locked){
    mode=role;locked=busy;
    copy.disabled=reset.disabled=locked;
    renderGrid(grid,draft,library,save,mode,locked);
    update();
  }
  copy.onclick=()=>{
    draft=matchup.copyDraft();
    save();
  };
  reset.onclick=()=>{draft=[{},{}];save();};
  return {refresh,snapshot,copyDraft:()=>structuredClone(draft),get custom(){return custom;}};
}

const examSources={training:'Training',match:'Match',scripted:'Scripted',custom:'Custom'};
export function examLineup(source,draft,library,mode,candidate){
  const {teams,controllers}=trainingLineup(draft,library,mode);
  const describe=n=>n==='candidate'?candidate:n==='script'?'Scripted':n.label;
  const details=controllers.map((team,i)=>{
    const roles=networkModes.flatMap((m,j)=>team[m]==='team'?[]:[labels[j]+' '+describe(team[m])]);
    team.partners?.forEach((n,j)=>roles.splice(j+1,0,'Cmd '+(j+2)+' '+describe(n)));
    if(team.firstBuy!=='auto')roles.push('First buy '+networkNames[team.firstBuy]);
    const keep=team.alwaysOne.filter(m=>m!=='off').map(m=>networkNames[m]);
    if(keep.length)roles.push('Always 1 '+keep.join(', '));
    return sides[i]+' · '+roles.join(' · ');
  }).join('\n');
  const label=examSources[source]+' · '+teamLabel(teamSize(draft))+' vs '+opponentSummary(controllers[1]);
  return {teams,controllers,source,label,details,battle:mode!=='commander'&&(source!=='training'||!!teams)};
}

export function createExamMatchup(presetId,library,matchup,opponents,sim){
  const seed=document.getElementById('exam-seed');
  const current=document.getElementById('exam-current');
  const reset=document.getElementById('exam-default');
  const key='frontier_exam_matchup_v1_'+presetId;
  const source=document.getElementById('exam-source');
  const map=document.getElementById('exam-map');
  const copy=document.getElementById('exam-copy');
  const grid=document.getElementById('exam-grid');
  const status=document.getElementById('exam-status');
  const note=document.getElementById('exam-note');
  let mode,locked,candidate,custom=[{},{}];
  try{
    const saved=JSON.parse(localStorage.getItem(key));
    if(['1','2','3'].includes(saved?.map))map.value=saved.map;
    if(saved?.first!=null)seed.value=saved.first;
    if(Object.hasOwn(examSources,saved?.source))source.value=saved.source;
    if(saved?.custom?.length===2&&saved.custom.every(t=>t&&typeof t==='object'))custom=saved.custom;
  }catch{}
  const draft=()=>({training:opponents.copyDraft,match:matchup.copyDraft,scripted:()=>[{},{}],custom:()=>custom})[source.value]();
  const mapSize=()=>Number(map.value)||(source.value==='match'?matchup.mapSize():MAP_KM);
  function snapshot(){
    const km=mapSize();
    return {...examLineup(source.value,draft(),library,mode,candidate),km,first:seed.value.trim()?parseSeed(seed.value):null};
  }
  function save(){
    try{localStorage.setItem(key,JSON.stringify({source:source.value,map:map.value,first:seed.value,custom}));}catch{}
    update();
  }
  function update(){
    try{
      const run=snapshot();
      status.textContent=status.title=run.label;
      note.textContent=run.km+'×'+run.km+' km · '+(run.km*2+1)+' zones. '+
        (run.first==null?'Default five seeds. ':'Five consecutive seeds from '+run.first+'. ')+
        (locked?'Lineup locked for all five seeds.':source.value==='custom'?'Edits only affect exams.':'Choose Customize a copy to edit this lineup.')+
        ' Blue '+(mode==='commander'?'commander 1':networkNames[mode])+' uses the selected test network.'+
        (run.km>1?' For longer travel times, consider Play until match ends.':'');
    }catch(e){status.textContent='Check lineup';note.textContent=e.message;}
  }
  function refresh(role=mode,busy=locked,name=candidate){
    if(locked&&busy)return;
    mode=role;locked=busy;candidate=name;
    const editable=source.value==='custom';
    seed.disabled=current.disabled=reset.disabled=locked;
    map.disabled=source.disabled=copy.disabled=locked;
    copy.textContent=editable?'Reset exam lineup':'Customize a copy';
    renderGrid(grid,draft(),library,save,mode,locked||!editable,candidate);
    update();
  }
  seed.oninput=save;
  current.onclick=()=>{seed.value=String(sim.exports.sim_match_seed()>>>0);save();};
  reset.onclick=()=>{seed.value='';save();};
  map.onchange=source.onchange=()=>{refresh();save();};
  copy.onclick=()=>{
    if(source.value==='match'&&map.value==='auto')map.value=String(mapSize());
    custom=source.value==='custom'?[{},{}]:draft();
    source.value='custom';
    source.onchange();
  };
  document.getElementById('match-setup').addEventListener('change',()=>{
    if(source.value==='match')refresh();
  });
  return {snapshot,refresh};
}
