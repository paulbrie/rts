import {MAP_KM, MAP_NAME, wasmUrl} from './battlefield.js';
import {highwayZ} from './city.js';

export function parseSeed(value){
  const s=String(value??'').trim();
  if(!/^\d{1,10}$/.test(s)||Number(s)>0xffffffff)throw Error('Enter a whole number from 0 to 4294967295.');
  return Number(s);
}
export function randomSeed(previous){
  const n=crypto.getRandomValues(new Uint32Array(1))[0];
  return n===previous?(n+1)>>>0:n;
}
export function initialSeed(search){
  const raw=new URLSearchParams(search).get('seed');
  try{return parseSeed(raw);}catch{return randomSeed();}
}
export function mapUrl(location,km,seed){
  const url=new URL(location);
  url.searchParams.set('map',km);
  url.searchParams.set('seed',parseSeed(seed));
  return url;
}
export function examSeed(mode,index,first){
  if(first!=null)return {seedLo:(parseSeed(first)+index)>>>0,seedHi:0};
  const base=mode==='commander'?0xC00D0000:0xE4A10000;
  return {seedLo:(base+Math.imul(index+1,0x9E3779B9))>>>0,seedHi:index+1};
}

// A separate WASM world keeps previews out of the live match and its RNG.
export async function previewWorld(module,km,seed){
  const {exports:ex}=await WebAssembly.instantiate(module,{});
  if(ex.sim_map_km()!==km)throw Error('Incorrect map module');
  ex.sim_init(seed);
  const data=(pointer,count)=>new Float32Array(ex.memory.buffer,pointer,count);
  return {
    terrain:ex.sim_terrain_height,
    zones:data(ex.sim_render_zones_ptr(),(km*2+1)*8),
    objects:data(ex.sim_obstacles_ptr(),ex.sim_obstacles_len()*8),
    forests:data(ex.sim_forests_ptr(),ex.sim_forests_len()*3)
  };
}

function drawPreview(canvas,km,{terrain,zones,objects,forests}){
  const ctx=canvas.getContext('2d'), w=canvas.width, scale=w/(km*1000);
  const coord=x=>x*scale+w/2;
  const bg=ctx.createImageData(w,w);
  for(let py=0;py<w;py++)for(let px=0;px<w;px++){
    const x=(px-w/2)/scale,z=(py-w/2)/scale;
    const h=terrain(x,z);
    const line=Math.abs(h%1.5-.75)<.075?9:0;
    const v=Math.floor(h*2.5)-line;
    const i=4*(py*w+px);
    bg.data[i]=18+v;bg.data[i+1]=43+v;bg.data[i+2]=45+v*.8;bg.data[i+3]=255;
  }
  ctx.putImageData(bg,0,0);
  function circle(x,y,r,fill,stroke){
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fillStyle=fill;ctx.fill();
    if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}
  }
  for(let i=0;i<forests.length;i+=3)
    circle(coord(forests[i]),coord(forests[i+1]),forests[i+2]*scale,'#43846399');
  ctx.strokeStyle='#bdc5ab88';ctx.lineWidth=2;ctx.beginPath();
  for(let x=-km*500+133;x<=km*500-133;x+=4)ctx.lineTo(coord(x),coord(highwayZ(x)));
  ctx.stroke();
  for(let i=0;i<objects.length;i+=8){
    const x=coord(objects[i]),z=coord(objects[i+2]),r=Math.max(1,objects[i+3]*scale),kind=objects[i+5];
    if(kind===0)circle(x,z,r,'#0d2924cc');
    else if(kind===2||kind===3){
      ctx.fillStyle=objects[i+6]?'#ff897f':'#6ccaff';
      ctx.fillRect(x-5,z-5,10,10);
    }else{
      ctx.fillStyle=kind===4?'#c4c5ad':'#172f33';
      ctx.fillRect(x-r,z-r,2*r,2*r);
    }
  }
  ctx.lineWidth=1;ctx.strokeStyle='#e6faf51c';
  for(let a=w/6;a<w;a+=w/6){
    ctx.beginPath();ctx.moveTo(a,0);ctx.lineTo(a,w);ctx.moveTo(0,a);ctx.lineTo(w,a);ctx.stroke();
  }
  ctx.font='700 15px monospace';ctx.textAlign='center';ctx.textBaseline='middle';
  for(let i=0;i<zones.length;i+=8){
    const x=coord(zones[i]),y=coord(zones[i+2]);
    circle(x,y,Math.max(13,zones[i+3]*scale),'#09171cce','#f0ebe0');
    ctx.fillStyle='#fff';ctx.fillText(String.fromCharCode(65+i/8),x,y+1);
  }
}

export function createMapPicker(sim,startMap,busy){
  const el=id=>document.getElementById(id);
  const dialog=el('match-setup'),size=el('map-size'),input=el('map-seed');
  const preview=el('map-preview'),info=el('preview-info'),error=el('map-error');
  const recent=el('recent-maps'),keep=el('keep-seed'),mapTab=el('map-tab'),teamTab=el('teams-tab');
  const live=()=>sim.exports.sim_match_seed()>>>0;
  const key='frontier_recent_maps_v1';
  let historyList=[],timer,request=0,dirty=false;
  try{
    keep.checked=localStorage.getItem('frontier_keep_seed')==='1';
    const items=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(items))historyList=items.filter(m=>[1,2,3].includes(m?.km)&&Number.isInteger(m.seed)&&m.seed>=0&&m.seed<=0xffffffff).slice(0,6);
  }catch{}
  const modules=new Map([[MAP_KM,sim.wasmModule]]);
  function updateSeed(){
    const seed=live();
    el('map-current').textContent=MAP_NAME+' · '+seed;
    el('live-map').textContent=MAP_NAME+' · Seed '+seed;
    el('exam-current').title='Start with seed '+seed+' from the live match';
    const url=mapUrl(location.href,MAP_KM,seed);
    if(url.href!==location.href)history.replaceState(history.state,'',url);
    historyList=[{km:MAP_KM,seed},...historyList.filter(m=>m.km!==MAP_KM||m.seed!==seed)].slice(0,6);
    try{localStorage.setItem(key,JSON.stringify(historyList));}catch{}
    recent.replaceChildren(new Option('Recent maps…',''),...historyList.map(({km,seed},i)=>
      new Option(km+'×'+km+' km · '+seed+(i===0?' · Live':''),i)));
    if(!dirty)input.value=String(seed);
  }
  function describeRestart(){
    el('repeat-note').textContent=(keep.checked?'Same seed':'New seed')+' · 5s';
    el('btn-play-again').querySelector('span').textContent=keep.checked?'Replay map':'New map';
    try{localStorage.setItem('frontier_keep_seed',keep.checked?'1':'0');}catch{}
  }
  function read(){
    const km=Number(size.value),seed=parseSeed(input.value);
    if(km!==MAP_KM&&busy())throw Error('A run is active. Pause training or wait for it to finish before changing size.');
    return {km,seed};
  }
  function refresh(){
    clearTimeout(timer);
    const id=++request,km=Number(size.value);
    error.textContent='';
    input.removeAttribute('aria-invalid');
    el('size-change').hidden=km===MAP_KM;
    el('copy-seed').disabled=el('play-map').disabled=el('match-start').disabled=false;
    let seed;
    try{seed=parseSeed(input.value);}
    catch(e){
      input.setAttribute('aria-invalid','true');
      error.textContent=e.message;
      el('copy-seed').disabled=el('play-map').disabled=el('match-start').disabled=true;
      el('planned-map').textContent=km+'×'+km+' km · '+(2*km+1)+' zones';
      if(el('map-pane').hidden)error.textContent='Correct the seed under Map & seed.';
      preview.hidden=true;info.textContent='Waiting for seed';return;
    }
    el('planned-map').textContent=km+'×'+km+' km · '+(2*km+1)+' zones · Seed '+seed;
    if(!dialog.open||el('map-pane').hidden)return;
    preview.hidden=true;info.textContent='Generating preview…';
    timer=setTimeout(async()=>{
      try{
        if(!modules.has(km)){
          const response=await fetch(wasmUrl(km));
          if(!response.ok)throw Error('Map unavailable');
          modules.set(km,await WebAssembly.compile(await response.arrayBuffer()));
        }
        if(id!==request)return;
        const world=await previewWorld(modules.get(km),km,seed);
        if(id!==request)return;
        drawPreview(preview,km,world);
        preview.hidden=false;info.textContent='';
      }catch{
        if(id===request)info.textContent='Preview unavailable';
      }
    },110);
  }
  function setDraft(km,seed){
    input.value=String(seed);
    size.value=String(km);
    size.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function switchPane(teams){
    el('map-pane').hidden=el('play-map').hidden=teams;
    el('teams-pane').hidden=el('match-start').hidden=!teams;
    mapTab.setAttribute('aria-pressed',String(!teams));
    teamTab.setAttribute('aria-pressed',String(teams));
    el('setup-caption').textContent=teams?'Applies the edited lineup and turns on Blue AI.':'Keeps the live teams. To apply edits, start from AI teams.';
    el('setup-scroll').scrollTop=0;
    refresh();
  }
  function open(teams=false){
    if(!dirty)setDraft(MAP_KM,live());
    if(input.hasAttribute('aria-invalid'))teams=false;
    dialog.showModal();
    switchPane(teams);
    (teams?teamTab:mapTab).focus();
  }
  size.addEventListener('change',()=>{
    dirty=Number(size.value)!==MAP_KM||input.value!==String(live());
    for(const radio of dialog.querySelectorAll('[name=km]'))radio.checked=radio.value===size.value;
    refresh();
  });
  for(const radio of dialog.querySelectorAll('[name=km]'))radio.onchange=()=>setDraft(radio.value,input.value);
  input.oninput=()=>{dirty=true;refresh();};
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();el('play-map').click();}};
  el('random-seed').onclick=()=>setDraft(size.value,randomSeed(Number(input.value)));
  el('use-live').onclick=()=>setDraft(MAP_KM,live());
  recent.onchange=()=>{
    const m=historyList[recent.value];
    if(m)setDraft(m.km,m.seed);
    recent.value='';
  };
  keep.onchange=describeRestart;
  el('map-open').onclick=el('victory-map').onclick=()=>open();
  el('match-open').onclick=()=>open(true);
  el('setup-close').onclick=()=>dialog.close();
  mapTab.onclick=()=>switchPane(false);
  teamTab.onclick=()=>switchPane(true);
  dialog.addEventListener('close',()=>{request++;clearTimeout(timer);});
  el('play-map').onclick=()=>{
    try{
      const {km,seed}=read();
      startMap(km,seed);
      dirty=false;
      dialog.close();
    }catch(e){error.textContent=e.message;}
  };
  el('copy-seed').onclick=async()=>{
    let value;
    try{value=parseSeed(input.value);}catch{input.focus();return;}
    try{await navigator.clipboard.writeText(String(value));el('copy-seed').textContent='Copied';}
    catch{input.focus();input.select();error.textContent='Seed selected. Press Ctrl+C or ⌘C to copy.';}
    setTimeout(()=>{el('copy-seed').textContent='Copy seed';},1600);
  };
  updateSeed();describeRestart();
  return {
    read,updateSeed,
    applied(){dirty=false;dialog.close();},
    nextSeed:()=>keep.checked?live():randomSeed(live()),
    isOpen:()=>dialog.open
  };
}
