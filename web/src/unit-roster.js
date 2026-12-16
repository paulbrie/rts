import {pilotModes,validateNetwork,networkLabel,networkDefaults} from './network-library.js';
import {MAX_UNITS,UNIT_STRIDE_FLOATS} from './wasm-bridge.js';

const labels=['Tank','Attack heli','Transport','Infantry','Support','Mobile AA','Artillery','Stryker'];
const sides=['Blue','Red'];
const category=(f,k)=>MAX_UNITS+f*pilotModes.length+k;
const el=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
const format=n=>Number(n.toFixed(1));

export function records(sim){
  const ex=sim.exports;
  const data=new Float32Array(ex.memory.buffer,ex.sim_records_ptr(),7*ex.sim_records_len());
  return index=>{
    const i=index*7;
    return {id:data[i],side:data[i+1],kind:data[i+2],spawnTick:data[i+3],
      damageDealt:format(data[i+4]),damageTaken:format(data[i+5]),kills:data[i+6]};
  };
}

export function assignController(sim,key,kind,network){
  if(network){
    validateNetwork(network);
    if(network.mode!==pilotModes[kind])throw Error('Wrong unit category');
  }
  const choice=network===null?-1:network===false?0:network.id??(-2-network.generation);
  const ptr=sim.exports.sim_choose(key,choice,network?.hidden??0);
  if(network){
    if(!ptr)throw Error('Controller unavailable');
    new Float32Array(sim.exports.memory.buffer,ptr,network.weights.length).set(network.weights);
  }
}

// Persist category choices only. A slot number can refer to a different unit after a reset.
export function rosterPreferences(sim,library,toast){
  const storageKey='frontier_roster_v1_'+sim.preset.id;
  let choices={};
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey));
    if(saved && typeof saved==='object' && !Array.isArray(saved))choices=saved;
  }catch{}
  function save(){
    try{localStorage.setItem(storageKey,JSON.stringify(choices));}
    catch{toast('Controller changes could not be saved in this browser');}
  }
  function remember(side,k,network){
    const key=side+'/'+pilotModes[k];
    if(network===null)delete choices[key];
    else choices[key]=network===false?'script':network.id??network;
    save();
  }
  function restore(){
    let missing=0;
    for(const side of [0,1])pilotModes.forEach((mode,k)=>{
      const value=choices[side+'/'+mode];
      if(value===undefined)return;
      const network=value==='script'?false:typeof value==='number'
        ?library.find(n=>n.id===value && n.mode===mode):value;
      try{
        if(network==null)throw Error('Missing network');
        assignController(sim,category(side,k),k,network);
      }catch{missing++;}
    });
    if(missing)toast('Some saved controllers are unavailable. Using inherited orders.');
  }
  return {remember,restore,clear(){choices={}; save();}};
}

export function liveUnits(sim){
  const ex=sim.exports, {units,extraAmmo}=sim.views();
  const hp=new Float32Array(ex.memory.buffer,ex.sim_roster_hp_ptr(),MAX_UNITS);
  const ammo=new Float32Array(ex.memory.buffer,ex.sim_roster_ammo_ptr(),MAX_UNITS);
  const get=records(sim), visible=new Set(), teams=[[],[]];
  const total=sim.readHud().renderUnitTotal;
  for(let i=0;i<total;i++)visible.add(units[i*UNIT_STRIDE_FLOATS+12]);
  for(let id=0;id<MAX_UNITS;id++){
    const carrier=ex.sim_roster_carrier(id);
    if(!visible.has(id) && !visible.has(carrier))continue;
    const {side,kind}=get(ex.sim_record_id(id));
    const cfg=sim.preset.data[kind===7?8:kind]; // Match rules occupy slot 7.
    const pools=[[['Impact','Volley','Ammo','Ammo','Supply'][kind]??'Ammo',ammo[id],cfg.ammo]];
    if(kind<=1)pools.push(['Pulse',extraAmmo[id*2],cfg.pulseAmmo]);
    if(kind===1)pools.push(['Missiles',extraAmmo[id*2+1],cfg.echoAmmo]);
    teams[side].push({id,kind,carrier,hp:hp[id],max:cfg.hp,pools});
  }
  return teams;
}

function mountLiveRoster(panel,sim){
  const box=el('details'), heading=el('summary','Live units · HP & ammo');
  box.id='live-units';
  box.append(heading);
  const groups=sides.map((side,f)=>{
    const group=el('div'),title=el('div'),body=el('div');
    group.className=f?'red':'blue';
    title.className='live-title';
    group.append(title,body);
    box.append(group);
    return {title,body};
  });
  box.append(el('small','Only units visible in the current view are listed. ↳ shows the carrier ID.'));
  panel.append(box);
  let last='';
  function update(){
    if(!box.open)return;
    const teams=liveUnits(sim);
    const key=JSON.stringify(teams.map(team=>team.map(u=>[u.id,u.kind,u.carrier,Math.ceil(u.hp),...u.pools.map(p=>Math.floor(p[1]))])));
    if(last===key)return;
    last=key;
    teams.forEach((team,f)=>{
      const {title,body}=groups[f];
      title.textContent=sides[f]+' · '+team.length;
      body.replaceChildren();
      for(const u of team){
        const row=el('div');
        row.className='live-row';
        const name=el('span',labels[u.kind]+' #'+u.id);
        if(sim.matchup?.[f]?.partners?.length)name.append(el('small','Cmd '+(1+sim.exports.sim_unit_commander(u.id))));
        if(u.carrier>=0)name.append(el('small','↳ #'+u.carrier));
        function meter(label,value,max,color){
          const line=el('div',label+' '+value+'/'+max);
          const bar=el('div');
          bar.style.setProperty('--fill',Math.min(100,100*value/max)+'%');
          bar.style.setProperty('--tint',value<=max*.2?'#ff806c':color);
          line.append(bar);
          return line;
        }
        const supplies=el('div');
        for(const [label,value,max] of u.pools)
          supplies.append(meter(label,Math.floor(value),max,'#f8c95f'));
        row.append(name,meter('HP',Math.ceil(u.hp),u.max,'#61dbae'),supplies);
        body.append(row);
      }
    });
  }
  box.ontoggle=update;
  return update;
}

export function createRoster(sim,lab,library,toast){
  const preferences=rosterPreferences(sim,library,toast);
  preferences.restore();
  const panel=document.getElementById('commander-orders');
  const updateLive=mountLiveRoster(panel,sim);
  const details=el('details');
  details.id='unit-roster';
  details.open=window.innerHeight>=850;
  const summary=el('summary','Unit controllers & stats');
  const grid=el('div');
  const hint=el('small','↳ Inherited. Team orders use the commander’s priorities without a separate unit network. G = generation, v = saved version. Open a type for individual controls. Unit types are saved. Individual overrides last this battle. Manual orders take priority.');
  details.append(summary,grid,hint);
  panel.append(details);
  const ex=sim.exports;
  const dialog=document.getElementById('final-roster');
  document.getElementById('show-roster').onclick=()=>{
    const get=records(sim);
    const body=dialog.querySelector('tbody');
    body.replaceChildren();
    for(let i=0;i<ex.sim_records_len();i++){
      const r=get(i);
      const row=el('tr');
      row.className=r.side?'red':'blue';
      for(const value of [sides[r.side]+' #'+r.id,labels[r.kind],Math.floor(r.spawnTick/60)+'s',r.damageDealt,r.damageTaken,r.kills])
        row.append(el('td',value));
      body.append(row);
    }
    dialog.showModal();
  };
  const selected=new Set();

  function inherited(f,k,id){
    const mode=pilotModes[k];
    const manual=ex.sim_commander_mode(f)===0;
    const direct=!f && lab.liveController(mode);
    if(direct)return networkLabel(direct,mode);
    if(sim.matchup){
      if(manual)return 'Manual';
      const setting=sim.matchup[f][mode];
      if(setting==='script')return 'Scripted';
      if(setting!=='team')return networkLabel(setting,mode);
      if(sim.matchup[f].partners){
        if(id===undefined)return 'Team orders';
        const seat=ex.sim_unit_commander(id);
        const commander=seat?sim.matchup[f].partners[seat-1]:sim.matchup[f].commander;
        return 'Cmd '+(seat+1)+' · '+(commander==='script'?'Scripted':networkLabel(commander,'commander'));
      }
      const commander=sim.matchup[f].commander;
      return commander==='script'?'Scripted':'Team orders';
    }
    if(!f){
      const commander=lab.liveController('commander');
      if(commander)return 'Team orders';
    }
    return manual?'Manual':'Scripted';
  }
  function name(code,k,fallback){
    if(code===-1)return fallback;
    if(code===0)return 'Scripted';
    if(code<0)return networkLabel({generation:-2-code},pilotModes[k]);
    const n=library.find(n=>n.id===code);
    return n?networkLabel(n):'NN #'+code;
  }
  function controller(f,k,id){
    const base=name(ex.sim_choice(category(f,k)),k,inherited(f,k,id));
    return id===undefined?base:name(ex.sim_choice(id),k,base);
  }
  function badge(f,k,id){
    if(ex.sim_manual_path(id))return 'Manual';
    const current=controller(f,k,id);
    if(current.startsWith('Cmd '))return current;
    if(current==='Team orders'){
      const commander=sim.matchup?.[f]?.commander || lab.liveController('commander');
      return commander && commander!=='script' ? 'Team · '+networkLabel(commander,'commander') : current;
    }
    return current==='Manual'||current==='Scripted'?current:'NN · '+current;
  }
  function selector(f,k,id){
    const individual=id!==undefined;
    const key=individual?id:category(f,k);
    const record=individual?ex.sim_record_id(id):null;
    const choice=ex.sim_choice(key);
    const field=el('select');
    field.className=f?'red':'blue';
    const label=sides[f]+' '+labels[k]+(individual?' #'+id:'');
    field.setAttribute('aria-label',label+' controller');
    const base=individual?name(ex.sim_choice(category(f,k)),k,inherited(f,k,id)):inherited(f,k);
    field.add(new Option('↳ '+base,'-1'));
    field.add(new Option('Scripted','0'));
    if(choice < -1)field.add(new Option(name(choice,k),choice));
    field.add(new Option(networkDefaults[pilotModes[k]]+' · current champion','champion'));
    for(const n of library.filter(n=>n.mode===pilotModes[k])){
      const opt=new Option(networkLabel(n),n.id);
      opt.title=opt.text+' · Generation '+n.generation;
      field.add(opt);
    }
    field.value=String(choice);
    field.title=label+' · '+(choice===-1?'Inherited · ':'')+field.selectedOptions[0].text;
    field.onchange=()=>{
      try{
        if(individual && (record!==ex.sim_record_id(id)||!visible().some(r=>r.id===id))) throw Error('Unit no longer visible');
        const value=field.value;
        const n=value==='-1'?null:value==='0'?false:value==='champion'?lab.champion(pilotModes[k]):library.find(n=>n.id===Number(value));
        if(n===undefined)throw Error('Version unavailable');
        assignController(sim,key,k,n);
        toast(label+' · '+controller(f,k,id));
        if(!individual)preferences.remember(f,k,n);
      }catch(e){toast(e.message);}
      field.blur();
      last='';
      refresh();
    };
    return field;
  }
  function visible(){
    const units=sim.views().units, total=sim.readHud().renderUnitTotal;
    const get=records(sim),list=[];
    for(let j=0;j<total;j++) list.push(get(ex.sim_record_id(units[j*UNIT_STRIDE_FLOATS+12])));
    return list;
  }
  let last='';
  let counters=[];
  function refresh(){
    updateLive();
    if(!details.open)return;
    const list=visible();
    const key=JSON.stringify([library.length,[...selected],labels.map((_,k)=>[0,1].map(f=>[controller(f,k),ex.sim_choice(category(f,k))])),
      list.map(r=>[r.id,r.spawnTick,r.side,r.kind,ex.sim_choice(r.id)])]);
    if(key!==last && !grid.contains(document.activeElement)){
      last=key;
      counters=[];
      grid.replaceChildren();
      const head=el('div');
      head.className='roster-line';
      for(const title of ['Unit type',...sides])head.append(el('strong',title));
      grid.append(head);
      labels.forEach((label,k)=>{
        const line=el('div');
        line.className='roster-line';
        const open=selected.has(k);
        const btn=el('button',(open?'▾ ':'▸ ')+label);
        btn.setAttribute('aria-expanded',String(open));
        btn.onclick=()=>{
          if(open)selected.delete(k);else selected.add(k);
          btn.blur();refresh();
        };
        line.append(btn,selector(0,k),selector(1,k));
        grid.append(line);
        if(!open)return;
        const rows=list.filter(r=>r.kind===k);
        if(!rows.length){grid.append(el('small','No visible units'));return;}
        const sub=el('div');
        sub.className='roster-unit';
        for(const text of ['ID','Unit pilot','Dealt','Taken','Kills'])sub.append(el('small',text));
        grid.append(sub);
        for(const r of rows){
          const row=el('div');
          row.className='roster-unit '+(r.side?'red':'blue');
          const cells=['damageDealt','damageTaken','kills'].map(()=>el('span'));
          row.append(el('span','#'+r.id),selector(r.side,k,r.id),...cells);
          grid.append(row);
          counters.push({id:r.id,cells});
        }
      });
    }
    for(const {id,cells} of counters){
      const r=list.find(r=>r.id===id);
      if(r)[r.damageDealt,r.damageTaken,r.kills].forEach((v,i)=>cells[i].textContent=v);
    }
  }
  details.ontoggle=refresh;
  return {refresh,preferences,badge,inspector(id){
    const r=records(sim)(ex.sim_record_id(id));
    const block=el('div');
    block.className='unit-totals';
    block.append(el('div','Unit pilot · '+badge(r.side,r.kind,id)));
    const line=el('div');
    for(const [label,value] of [['Dealt',r.damageDealt],['Taken',r.damageTaken],['Kills',r.kills]]){
      const stat=el('span',label+' ');
      stat.append(el('b',value));line.append(stat);
    }
    block.append(line);
    return block;
  }};
}
