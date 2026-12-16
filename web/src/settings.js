import {UNIT_NAMES} from './wasm-bridge.js';
import {rows,validate,upgradeMissileSettings} from './settings-schema.js';

const el = id=>document.getElementById(id);
el('launch').href='./'+location.search;
const names = [...UNIT_NAMES.slice(0,7),'Match rules',UNIT_NAMES[7],'Training history'];
const label = v=>v.name+' · v'+v.version;
const message = text=>el('message').textContent=text;
const round = n=>Number(n.toFixed(5));
const groups = [
  ['Deployment',[0,1,2,14]],['Movement',[3,4,5,16,6,7]],['Combat',[8,9,10,11,12,13,15]]
];
const globalGroups = [
  ['Victory and economy',[0,18,1,19,2,3,4]],['Terrain and buildings',[5,6]],
  ['Logistics',[7,9,12,13,16,17]],['Standard AI behavior',[10,11]]
];
let versions, runs, base, selected, draft, section=0, history=[], copyName;
const byId = id=>versions.find(v=>v.id===Number(id));
const reference = ()=>byId(el('compare').value);
const differs = (i,v)=>rows[i].filter(f=>draft[i][f.key]!==v.data[i][f.key]).length;
const dirty = ()=>!!copyName || rows.some((_,i)=>differs(i,selected));
function node(tag,text,cls) {
  const n=document.createElement(tag);
  n.textContent=text;
  if(cls)n.className=cls;
  return n;
}
async function api(body) {
  const res=await fetch('./api/settings',body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const data=await res.json();
  if(!res.ok) throw Error(data.error);
  return data;
}
async function load(id) {
  const state=await api();
  ({versions,runs}=state);
  for(const v of versions)upgradeMissileSettings(v.data);
  base=versions.find(v=>v.name==='Default');
  el('active').textContent='Active · '+label(byId(state.active));
  for(const key of ['preset','compare']){
    el(key).replaceChildren(...versions.map(v=>new Option(label(v),v.id)));
  }
  el('compare').value=base.id;
  select(byId(id || state.active));
}
function select(v){
  selected=v;
  el('preset').value=v.id;
  draft=structuredClone(v.data);
  copyName=null;
  el('name').value='';
  el('name').placeholder=v.name==='Default'?'New preset name':v.name;
  history=[];
  render();
}
function checkpoint(){
  history.push(structuredClone(draft));
  if(history.length>100)history.shift();
}
function update(){
  let changes=0;
  rows.forEach((_,i)=>{
    const n=differs(i,reference());
    el('tab'+i).textContent=names[i]+(n?' · '+n:'');
    changes+=differs(i,selected);
  });
  el('undo').disabled=!history.length;
  el('save').disabled=!dirty();
  el('apply').textContent=dirty()?'Save & apply':'Apply';
  message((copyName || label(selected))+' · '+(changes?changes+' unsaved change'+(changes===1?'':'s'):copyName?'Unsaved copy':'Saved'));
}
function field(f){
  const row=node('div','','field');
  const key=f.key;
  const title=node('label',f.label);
  const slider=document.createElement('input');
  const number=document.createElement('input');
  title.htmlFor=number.id='field-'+key;
  slider.type='range';
  number.type='number';
  const display=v=>round(v*f.scale);
  for(const input of [slider,number]){
    input.min=display(f.min);
    input.max=display(f.max);
    input.step=f.integer?'1':'any';
    input.setAttribute('aria-label',f.label+' '+f.unit);
  }
  const ref=node('span','vs '+display(reference().data[section][key]),'reference');
  const reset=node('button','↺');
  reset.setAttribute('aria-label','Reset '+f.label);
  reset.title='Reset '+f.label+' to '+display(base.data[section][key])+' '+f.unit;
  row.title=reset.title;
  function sync(){
    const value=draft[section][key];
    number.value=slider.value=display(value);
    row.classList.toggle('changed',value!==reference().data[section][key]);
  }
  function set(value){
    if(value!==draft[section][key]){
      checkpoint();
      draft[section][key]=value;
    }
    sync();
    update();
  }
  reset.onclick=()=>set(base.data[section][key]);
  slider.oninput=()=>number.value=round(+slider.value);
  for(const input of [slider,number]) input.onchange=()=>{
    if(!input.value || !input.validity.valid){
      sync();
      message('Enter a value from '+input.min+' to '+input.max+' '+f.unit);
      return;
    }
    set(Math.min(f.max,Math.max(f.min,+input.value/f.scale)));
  };
  sync();
  row.append(title,slider,number,node('span',f.unit),ref,reset);
  return row;
}
function filterSection(){
  const query=el('filter').value.trim().toLowerCase();
  let group,match=false;
  for(const row of el('fields').children){
    if(row.matches('h3')){
      group=row;
      group.hidden=!!query;
    }else if(row.matches('.field')){
      const text=group.textContent+' '+row.querySelector('label').textContent;
      row.hidden=!text.toLowerCase().includes(query);
      if(!row.hidden){group.hidden=false;match=true;}
    }else row.hidden=!!query;
  }
  el('no-results').hidden=!query||match;
}
el('filter').oninput=filterSection;
el('clear-filter').onclick=()=>{
  el('filter').value='';
  filterSection();
  el('filter').focus();
};
function render(){
  el('filter').hidden=section===9;
  el('title').textContent=names[section];
  el('reset').hidden=section===9;
  const panel=el('fields');
  panel.replaceChildren();
  const nav=el('nav');
  nav.replaceChildren();
  [0,1,2,3,4,5,6,8,7,9].forEach(i=>{
    const name=names[i];
    if(i===0 || i===7)nav.append(node('small',i?'Simulation':'Units'));
    const btn=node('button',name,section===i?'selected':'');
    btn.id='tab'+i;
    if(section===i)btn.setAttribute('aria-current','page');
    btn.onclick=()=>{
      if(section!==i)el('filter').value='';
      section=i;
      render();
      el('tab'+i).focus({preventScroll:true});
      if(document.querySelector('article').getBoundingClientRect().top<0)
        document.querySelector('article').scrollIntoView();
    };
    nav.append(btn);
  });
  if(section===9){
    panel.append(node('h3','Latest 50 runs · UTC'));
    const table=node('table','');
    function line(values,tag='td'){
      const tr=node('tr','');
      tr.append(...values.map(v=>node(tag,v)));
      table.append(tr);
    }
    line(['Started','Preset','Mode','Last gen','Best score'],'th');
    for(const r of runs)line([r.started,label(byId(r.revision)),r.mode,r.generation,r.score.toFixed(2)]);
    panel.append(table);
    if(!runs.length) panel.append(node('p','Run training in Neural Lab to see results here.'));
  } else {
    for(const [heading,indices] of section===7?globalGroups:groups){
      if(section===4 && heading==='Combat')continue;
      panel.append(node('h3',heading));
      let fields=indices;
      if(section<2 && heading==='Deployment')fields=[0,1,2,17,...(section===1?[18]:[]),14];
      if(section===1 && heading==='Combat')fields=[8,9,10,11,19,12,13,15];
      for(const j of fields){
        if(section!==7 && section!==5 && (j===9 || j===11))continue;
        if(section!==7 && j===7 && ![1,2].includes(section))continue;
        panel.append(field(rows[section][j]));
      }
      if(section===1 && heading==='Deployment'){
        panel.append(node('p','Choose 2, 3 or 4 missiles per attack helicopter. The game reserves these for enemy tanks.'));
      }
      if(section===5 && heading==='Combat'){
        panel.append(node('p','Only Mobile AA can damage attack and transport helicopters.'));
        panel.append(field(rows[5][17]),
          node('p','Each eligible shell gets one chance across all Mobile AA units. Set 0% to disable interception or 100% to intercept every eligible shell.'));
      }
      if(section===1 && heading==='Combat'){
        panel.append(node('p','Missile damage sets the base HP loss per hit before armor and cover. Ground damage applies to the regular volley.'));
      }
      if(section===7 && heading==='Logistics'){
        panel.append(node('p','HQ buys back returning units and passengers within 65 m for one-third of each unit’s cost. Only support vehicles repair and resupply units.'));
      }
      if(section===7 && indices.includes(19)){
        panel.append(node('p','Set starting units to 0 for purchases only, 6 for a smaller army, or 14 for the full lineup. Each side receives the initial budget. Unit pilot training keeps its own starting lineup.'));
      }
      if(section===2 && heading==='Movement'){
        panel.append(node('h3','Airlift'), ...rows[2].slice(17).map(field),
          node('p','Vertical speed limits climb and descent. Unloading time applies to the entire load and starts below 9 m in the drop zone. Set it to 0 for immediate unloading.'));
      }
    }
  }
  filterSection();
  update();
}
function confirmEdit(text){
  const dialog=el('question');
  el('ask').textContent=text;
  dialog.returnValue='no';
  return new Promise(resolve=>{
    dialog.onclose=()=>resolve(dialog.returnValue==='yes');
    dialog.showModal();
  });
}
el('preset').onchange=async e=>{
  if(dirty() && !await confirmEdit('Discard unsaved edits?')) e.target.value=selected.id;
  else select(byId(e.target.value));
};
el('compare').onchange=render;
el('undo').onclick=()=>{draft=history.pop();render()};
el('reset').onclick=()=>{checkpoint();draft[section]=structuredClone(base.data[section]);render()};
el('all').onclick=()=>{checkpoint();draft=structuredClone(base.data);render()};
el('name').oninput=()=>{
  const name=el('name').value.trim();
  copyName=name && name!==selected.name?name:null;
  update();
};
el('copy').onclick=()=>{
  const input=el('name');
  if(!copyName)input.value=selected.name.slice(0,42)+' copy';
  input.oninput();
  input.select();
};
async function save(apply){
  try{
    let body={action:'apply',id:selected.id};
    if(dirty()){
      validate(draft);
      const latest=versions.find(v=>v.name===selected.name);
      const name=copyName || selected.name;
      if(name.toLowerCase()==='default'){
        el('name').focus();
        message('Enter a name in Save as to keep the default protected.');
        return;
      }
      if(!copyName && selected!==latest && !await confirmEdit('Save these values as the newest version of '+name+'?'))return;
      body={action:'save',data:draft,name,parent:copyName || selected.name==='Default'?null:latest.id,apply};
    }
    const {id}=await api(body);
    await load(id);
    message(label(selected)+(apply?' applied. Launch a game to use it.':' saved.'));
  } catch(e){message(e.message)}
}
el('save').onclick=()=>save(false);
el('apply').onclick=()=>save(true);
el('export').onclick=()=>{
  const link=document.createElement('a');
  link.download=(copyName||selected.name)+'.json';
  link.href=URL.createObjectURL(new Blob([JSON.stringify({schema:1,data:draft},null,2)],{type:'application/json'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
el('import').onclick=()=>el('file').click();
el('file').onchange=async e=>{
  try{
    const file=e.target.files[0];
    const doc=JSON.parse(await file.text());
    if(doc.schema!==1)throw Error('Unsupported preset format');
    for(const i of [0,1,2]) {
      for(const {key} of rows[i].slice(17)) doc.data[i][key] ??= base.data[i][key];
    }
    doc.data[8] ??= structuredClone(base.data[8]);
    if(doc.data[7].killReward===undefined){
      delete doc.data[7].zone;
      doc.data[7].killReward=base.data[7].killReward;
      doc.data[7].income=base.data[7].income;
    }
    validate(upgradeMissileSettings(doc.data));
    checkpoint();
    draft=doc.data;
    render();
  }catch(err){message(err.message)}
  e.target.value='';
};
window.onbeforeunload=e=>{if(selected && dirty()){e.preventDefault();e.returnValue=''}};
load().catch(err=>message(err.message));
