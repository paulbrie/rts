import {createMatchResults} from './match-results.js';
import {createMapPicker,initialSeed,mapUrl} from './map-picker.js';
import {MAP_KM, MAP_NAME, HQ_X, WASM_URL, ZONE_NAMES, fogCell} from './battlefield.js';
import {createArmyGraph} from './army-value.js';
import {createAutoRestart} from './auto-restart.js';
import {drawRanges,rangeLegend} from './range-rings.js';
import {createVehicleHud} from './vehicle-hud.js';
import {controls} from './interface-actions.js';
import {bindInterface} from './game-chat.js';
import {createCommanderOrders} from './commander-orders.js';
import {createRoster} from './unit-roster.js';
import {networks} from './network-library.js';
import {createTrails} from './trails.js';
import { drawBattleEffects } from './battle-effects.js';
import { unitStatus } from './unit-status.js';
// Main game bootstrap: loads Rust WASM sim, initializes pure WebGPU renderer, runs fixed-step loop & HUD.

import { createAudio } from './audio.js';
import { RtsCamera } from './camera.js';
import { setupInput } from './input.js';
import { projectToScreen } from './math.js';
import { createMinimap } from './minimap.js';
import { createNnLab } from './nn-lab.js';
import { createSimulationLog } from './simulation-export.js';
import { createRenderer } from './renderer.js';
import {
  loadSimWasm,
  NUM_ZONES,
  ORDER_NAMES,
  UNIT_COSTS,
  UNIT_NAMES,
  UNIT_STRIDE_FLOATS,
  ZONE_STRIDE_FLOATS,
} from './wasm-bridge.js';


const SPEED_STEPS = controls.speed;

async function boot() {
  const statusEl = document.getElementById('engine-status');
  const perfEl = document.getElementById('perf-pill');
  const canvas = document.getElementById('gpu-canvas');
  const unitHudCanvas = document.getElementById('unit-hud-canvas');
  const unitHudCtx = unitHudCanvas.getContext('2d');
  const marqueeEl = document.getElementById('marquee');
  const minimapCanvas = document.getElementById('minimap');
  const toastEl = document.getElementById('toast');

  const res = await fetch('./api/active');
  if (!res.ok) throw Error('Cannot load settings. Start the game using node serve.mjs');
  const sim = await loadSimWasm(WASM_URL,await res.json(),initialSeed(location.search));
  const rules = sim.preset.data[7];
  document.querySelectorAll('.settings-link').forEach(btn=>{
    btn.title = sim.preset.name + ' · v' + sim.preset.version;
    btn.onclick = ()=>window.open('./settings.html'+location.search,'_blank','noopener');
  });
  document.querySelectorAll('.score-cap,.win-rule').forEach(el=>{
    el.textContent = el.textContent.replace('1000',rules.points).replace('ALL 3','ALL '+NUM_ZONES);
  });
  document.querySelectorAll('.prod-cost').forEach((el,i)=>{
    const unit = sim.preset.data[i===7?8:i];
    el.textContent = unit.cost+' CP';
    el.parentElement.title = Math.round(unit.speed*3.6)+' km/h';
  });
  document.getElementById('radar-size').textContent='RADAR '+MAP_NAME;
  const roles = document.querySelectorAll('.prod-role');
  roles[2].textContent = rules.cargo+'× Airlift';
  roles[7].textContent=rules.cargo+'× Ground transport';
  roles[3].textContent = Number(sim.preset.data[3].capture.toFixed(2))+'× Capture';
  roles[6].textContent = Math.round(sim.preset.data[6].groundRange)+'m 155mm';
  for(const role of roles)role.parentElement.title=role.textContent+' · '+role.parentElement.title;
  const trails=createTrails();
  const graph=createArmyGraph(document.getElementById('army-value'));
  const simulationLog = createSimulationLog(sim,graph);
  const camera = new RtsCamera();
  const audio = createAudio();
  const renderer = await createRenderer(canvas, sim.terrainHeight, sim.readObstacles(), (msg) => {
    statusEl.textContent = msg;
    document.querySelector('#startup span').textContent=msg;
  }, rules.support);

  let renderedSeed=sim.exports.sim_match_seed();
  const pings = [];
  function addPing(x, y, z, rgb, maxRad = 5.5) {
    pings.push({ x, y, z, r: rgb[0], g: rgb[1], b: rgb[2], maxRad, age: 0 });
    if (pings.length > 16) pings.shift();
  }

  let toastTimer = 0;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    toastTimer = 2.2;
  }

  const minimap = createMinimap(minimapCanvas, sim.terrainHeight, camera, sim, addPing);
  const library = await networks().catch(()=>null);
  function startMap(km,seed){
    if(km===MAP_KM)return restartMatch(seed);
    // Carry playback and visibility across this size change only.
    const url=mapUrl(location.href,km,seed);
    try{
      sessionStorage.setItem('frontier_resize',JSON.stringify({url:url.href,speedIdx,fogEnabled,muted:audio.isMuted()}));
    }catch{}
    location.assign(url);
  }
  const mapPicker=createMapPicker(sim,startMap,()=>nnLab.busy());
  const nnLab = createNnLab({
    mapPicker,
    library:library || [], libraryError:!library,
    sim,
    camera,
    showToast,
    startMatch: (size,seed) => {
      roster.preferences.clear();
      setBlueAI(true);
      startMap(size,seed);
      showToast('Blue vs Red matchup started');
    },
    endMatch: () => {
      roster.preferences.clear();
      setBlueAI(false);
      document.getElementById('btn-nn-lab').title='Open Neural Lab';
      showToast('Blue returned to manual control · Red uses scripted AI');
    },
    onPilotToggle: ({ cmdOn, heliOn, matchup }) => {
      const btn = document.getElementById('btn-nn-lab');
      btn.title=matchup?'AI matchup active':cmdOn&&heliOn?'Commander and unit networks active':
        cmdOn?'Commander network active':heliOn?'Unit network active':'Open Neural Lab';
    },
  });
  const orderPanel=document.getElementById('commander-orders');
  const orderToggle=document.getElementById('orders-toggle');
  function showOrders(open){
    orderPanel.hidden=!open;
    orderToggle.setAttribute('aria-expanded',String(open));
    orderToggle.textContent=open?'Orders ▴':'Orders ▾';
  }
  const narrow=matchMedia('(max-width:675px)');
  showOrders(!narrow.matches);
  narrow.onchange=()=>showOrders(!narrow.matches);
  orderToggle.onclick=()=>showOrders(orderPanel.hidden);
  const refreshOrders=createCommanderOrders(sim,nnLab,library||[],(side,choice,seat)=>{
    const blueControl=sim.exports.sim_commander_mode(0)!==0;
    nnLab.setCommander(side,choice,seat);
    setBlueAI(side===0 ? choice!=='manual' : blueControl);
    roster.refresh();
    showToast((side?'Red':'Blue')+' commander updated');
  },showToast);
  const roster=createRoster(sim,nnLab,library||[],showToast);
  refreshOrders();
  try{if(localStorage.getItem('frontier_lab_open')==='1')nnLab.open();}catch{}

  const cmdAttackBtn = document.getElementById('cmd-attack');
  const cmdUnloadBtn = document.getElementById('cmd-unload');
  const viewBar=document.getElementById('vehicle-view');
  const vehicleHud=createVehicleHud(viewBar,sim);
  function exitView(){
    if(!camera.onboard)return;
    camera.onboard=null;
    sim.exports.sim_vehicle_view(-1);
    document.body.classList.remove('viewing-vehicle');
    viewBar.hidden=true;
  }
  document.getElementById('leave-vehicle').onclick=exitView;
  function enterView(hit){
    if(hit.faction && fogEnabled){
      showToast('Turn fog off for Red vehicle view');
      return;
    }
    if(!hit.faction)sim.selectUnit(hit.id,false);
    else sim.clearSelection();
    const height=sim.exports.sim_vehicle_view(hit.id);
    if(!height)return;
    const restTilt=hit.kind===0?-.105:-.33;
    camera.onboard={id:hit.id,kind:hit.kind,record:sim.exports.sim_record_id(hit.id),
      height,pan:0,restTilt,tilt:restTilt};
    vehicleHud.enter(hit);
    viewBar.hidden=false;
    document.body.classList.add('viewing-vehicle');
  }
  const input = setupInput({
    canvas,
    marqueeEl,
    camera,
    sim,
    addPing,
    onToast: showToast,
    onProduce: produceUnit,
    onVehicleView:enterView, onExitView:exitView,
    onModeChange: (mode) => {
      cmdAttackBtn.classList.toggle('active', mode === 'attack');
      cmdUnloadBtn.classList.toggle('active', mode === 'unload');
    },
  });

  // Wire UI buttons
  const btnPause = document.getElementById('btn-pause');
  const btnSpeed = document.getElementById('btn-speed');
  const btnAiBlue = document.getElementById('btn-aiblue');
  const btnFog = document.getElementById('btn-fog');
  const btnMute = document.getElementById('btn-mute');
  const btnHelp = document.getElementById('btn-help');
  const btnRestart = document.getElementById('btn-restart');
  const btnPlayAgain = document.getElementById('btn-play-again');
  const helpDialog = document.getElementById('help-dialog');

  let speedIdx = 0;
  btnPause.addEventListener('click', () => {
    const h = sim.readHud();
    sim.setPaused(!h.paused);
  });
  for(const speed of SPEED_STEPS)btnSpeed.add(new Option(speed+'×',speed));
  btnSpeed.onchange=()=>{
    speedIdx=btnSpeed.selectedIndex;
    sim.setSpeed(SPEED_STEPS[speedIdx]);
  };
  const aiKey='frontier_blue_auto_'+sim.preset.id;
  try{
    const stored=localStorage.getItem(aiKey);
    setBlueAI(stored===null ? !!sim.matchup||!!sim.readHud().aiBlueEnabled : stored==='1');
  }catch{}
  function setBlueAI(next) {
    try{localStorage.setItem(aiKey,next?'1':'0');}catch{}
    sim.setAiBlue(next);
    btnAiBlue.setAttribute('aria-pressed',String(next));
    btnAiBlue.classList.toggle('active', next);
  }
  btnAiBlue.addEventListener('click', () => {
    const next = !sim.readHud().aiBlueEnabled;
    setBlueAI(next);
    showToast(next ? 'Blue AI enabled' : 'Blue manual control restored');
  });
  const labelsButton=document.getElementById('btn-labels');
  let labelsOn=true;
  function setLabels(value){
    labelsOn=value;
    labelsButton.setAttribute('aria-pressed',String(value));
    labelsButton.classList.toggle('active',value);
    try{localStorage.setItem('frontier_pilot_labels',String(value));}catch{}
  }
  try{labelsOn=localStorage.getItem('frontier_pilot_labels')!=='false';}catch{}
  setLabels(labelsOn);
  labelsButton.onclick=()=>setLabels(!labelsOn);
  const routesButton=document.getElementById('btn-routes');
  function setRoutes(enabled){
    sim.exports.sim_show_routes(enabled?1:0);
    routesButton.classList.toggle('active',enabled);
    routesButton.setAttribute('aria-pressed',String(enabled));
  }
  let routesOn=false;
  try {routesOn=localStorage.getItem('frontier_show_routes')==='1';} catch {}
  setRoutes(routesOn);
  routesButton.onclick=()=>{
    routesOn=!routesOn;
    setRoutes(routesOn);
    try {localStorage.setItem('frontier_show_routes',routesOn?'1':'0');} catch {}
  };
  let fogEnabled = true;
  btnFog.addEventListener('click', () => {
    if (sim.readHud().selectedCount === 1) {
      sim.clearSelection();
      showToast('Returned to team view');
      return;
    }
    fogEnabled = !fogEnabled;
    sim.setFogEnabled(fogEnabled);
    btnFog.classList.toggle('active', fogEnabled);
    showToast(fogEnabled ? 'Fog of War enabled — scout to spot enemies' : 'Fog of War revealed (Observer View)');
  });
  function updateSound(){
    btnMute.textContent=audio.isMuted()?'Sound off':'Sound on';
    btnMute.setAttribute('aria-pressed',String(!audio.isMuted()));
  }
  updateSound();
  btnMute.onclick=()=>{audio.toggleMute();updateSound();};
  try{
    const previous=JSON.parse(sessionStorage.getItem('frontier_resize'));
    sessionStorage.removeItem('frontier_resize');
    if(previous?.url===location.href){
      if(SPEED_STEPS[previous.speedIdx]){
        btnSpeed.selectedIndex=previous.speedIdx;
        btnSpeed.onchange();
      }
      fogEnabled=previous.fogEnabled!==false;
      sim.setFogEnabled(fogEnabled);
      if(audio.isMuted()!==previous.muted)btnMute.click();
    }
  }catch{}
  const menu=document.getElementById('tools-menu');
  document.addEventListener('click',e=>{if(!menu.contains(e.target))menu.open=false;});
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;
    if(menu.open){
      menu.open=false;menu.querySelector('summary').focus();e.preventDefault();
    }
  });
  btnHelp.onclick=()=>{menu.open=false;helpDialog.showModal();};
  document.getElementById('btn-close-help').addEventListener('click', () => helpDialog.close());

  for (const id of ['export-simulation', 'export-final']) {
    document.getElementById(id).addEventListener('click', () => {
      const count = simulationLog.download();
      showToast(`Exported ${count} simulation snapshots to JSON`);
    });
  }

  const copyDialog = document.getElementById('copy-json');
  const copyField = copyDialog.querySelector('textarea');
  copyDialog.onclose = () => { copyField.value = ''; };
  for (const button of document.querySelectorAll('.copy-simulation')) {
    const label=button.querySelector('span')||button;
    let reset;
    button.onclick = async () => {
      clearTimeout(reset);
      button.disabled = true;
      label.textContent = 'Copying…';
      try {
        const json = JSON.stringify(simulationLog.exportData());
        try {
          await navigator.clipboard.writeText(json);
          label.textContent = 'Copied ✓';
        } catch {
          copyField.value = json;
          copyDialog.showModal();
          copyField.focus();
          copyField.select();
          label.textContent = 'Copy simulation';
        }
      } catch {
        label.textContent = 'Copy failed';
      } finally {
        button.disabled = false;
        reset = setTimeout(() => { label.textContent = 'Copy simulation'; }, 2200);
      }
    };
  }

  const restartMatch = (seed=sim.exports.sim_match_seed()>>>0) => {
    results.reset();
    exitView();
    const wasAi = sim.readHud().aiBlueEnabled;
    trails.reset();
    pings.length=0;
    accumulator=0;
    input.setSpecialMode(null);
    sim.init(seed);
    sim.setAiBlue(wasAi);
    sim.setFogEnabled(fogEnabled);
    sim.setSpeed(SPEED_STEPS[speedIdx]);
    nnLab.reapplyLivePilots();
    roster.preferences.restore();
    lastRefundCount = 0;
    camera.focus(-95*MAP_KM, 10, 235*MAP_KM);
    showToast(MAP_NAME+' · Seed '+seed+' · Capture all '+NUM_ZONES+' zones or reach '+rules.points+' VP');
  };
  const nextBattle=()=>restartMatch(mapPicker.nextSeed());
  const autoRestart=createAutoRestart(document.getElementById('auto-restart'),
    document.getElementById('restart-countdown'),nextBattle,sim.preset.id);
  const results=createMatchResults(autoRestart,rules.points,NUM_ZONES);
  btnRestart.addEventListener('click', ()=>restartMatch());
  btnPlayAgain.addEventListener('click', nextBattle);

  // Command buttons
  cmdAttackBtn.addEventListener('click', () => input.setSpecialMode('attack'));
  document.getElementById('cmd-load').addEventListener('click', () => {
    sim.orderLoadNearest();
    showToast('Transport ordered to pick up nearest Infantry');
  });
  cmdUnloadBtn.addEventListener('click', () => {
    const h = sim.readHud();
    if ([2,7].includes(h.selectedKind) && h.selectedCargo > 0) {
      sim.orderUnload(false, 0, 0);
      showToast('Transport deploying Infantry');
    } else {
      input.setSpecialMode('unload');
    }
  });
  document.getElementById('cmd-stop').addEventListener('click', () => sim.orderStop());

  // Reinforcement production buttons
  const prodBtns = [...document.querySelectorAll('.prod-btn')];
  const infantryBtn=prodBtns[3];
  const infantryTitle=infantryBtn.title;
  const infantryCost=infantryBtn.querySelector('.prod-cost');
  function updateInfantryQuote(){
    const ride=sim.infantryRide();
    const label=ride.vehicle===null?'Board #'+ride.carrier:ride.vehicle===2?'+ Air transport':'+ Stryker';
    if(roles[3].textContent!==label){
      roles[3].textContent=label;
      infantryCost.textContent=ride.cost+' CP';
      infantryCost.dataset.transport=ride.vehicle===null?'#'+ride.carrier:ride.vehicle===2?'+ Air':'+ Stryker';
      infantryBtn.title=infantryTitle+' · '+(ride.vehicle===null?
        'Boards transport #'+ride.carrier+' at HQ':
        'Includes a new '+UNIT_NAMES[ride.vehicle]+' · 2 unit slots')+' · Select the transport and press U to unload';
    }
    return ride;
  }
  updateInfantryQuote();
  function produceUnit(kind) {
    const ride=kind===3?updateInfantryQuote():null;
    const res = sim.produce(kind);
    if (res >= 0) {
      audio.playUnit(kind, 'deploy');
      if(ride){
        const carrier=sim.exports.sim_roster_carrier(res);
        showToast('Infantry #'+res+' aboard transport #'+carrier+' · '+ride.cost+' CP');
        updateInfantryQuote();
      } else showToast(`Deployed ${UNIT_NAMES[kind]} at West HQ`);
      addPing(30-HQ_X, sim.terrainHeight(30-HQ_X, 0), 0, [0.18, 0.72, 1.0], 20.0);
    } else if (res === -2) {
      showToast(ride?.slots===2?'Infantry and transport need two free unit slots':'Unit cap reached ('+rules.limit+' max per faction)');
    } else if (res === -3) {
      showToast(`Need ${ride?.cost??UNIT_COSTS[kind]} Command Points`);
    }
  }
  for (const btn of prodBtns) {
    btn.addEventListener('click', () => produceUnit(Number(btn.dataset.kind)));
  }

  // Click zone cards or 3D zone pins to snap camera to that zone
  const zoneCoords=[],zoneCards=[],zoneProgs=[],zonePins=[];
  const initialZones=sim.views().zones;
  const strip=document.querySelector('.zone-cards');
  strip.classList.toggle('compact',NUM_ZONES>3);
  ZONE_NAMES.forEach((name,i)=>{
    const o=i*ZONE_STRIDE_FLOATS;
    zoneCoords.push([initialZones[o],initialZones[o+2]]);
    const card=document.createElement('button');
    card.className='zone-card';
    card.type='button';
    card.id='zcard-'+i;
    card.dataset.zone=i;
    card.title='Jump camera to Zone '+name;
    card.setAttribute('aria-label','Go to '+name);
    card.innerHTML='<span class="zone-letter">'+name[0]+'</span><span class="zone-name">'+name.toUpperCase()+
      '</span><div class="zone-prog"><div class="zone-prog-fill" id="zprog-'+i+'"></div></div>';
    strip.append(card);
    const pin=document.createElement('button');
    pin.type='button';
    pin.id='pin-'+i;
    pin.className='zone-pin';
    pin.textContent=name.toUpperCase();
    document.getElementById('zone-pins').append(pin);
    zoneCards.push(card);
    zoneProgs.push(card.querySelector('.zone-prog-fill'));
    zonePins.push(pin);
    const jump=()=>camera.focus(...zoneCoords[i],190);
    card.onclick=pin.onclick=jump;
  });

  bindInterface(actions=>{
    if(actions.telemetry){
      const q=actions.telemetry;
      return q.source==='match'?simulationLog.inspect(q.unitId):{status:nnLab.trainingStatus(),...nnLab.readReports(q)};
    }
    const details=document.getElementById('unit-roster');
    const focus={Alpha:zoneCoords[0],Bravo:zoneCoords[1],Charlie:zoneCoords[2],
      'Blue base':[-HQ_X,0],'Red base':[HQ_X,0]};
    if(actions.training){
      const reason=nnLab.controlTraining(actions.training);
      if(reason)return {training:nnLab.trainingStatus(),notice:reason};
      return {training:nnLab.trainingStatus(),lab:nnLab.isOpen()};
    }
    for(const [key,value] of Object.entries(actions)){
      switch(key){
        case 'paused': sim.setPaused(value);break;
        case 'speed':
          speedIdx=SPEED_STEPS.indexOf(value);
          sim.setSpeed(value);
          btnSpeed.value=String(value);
          break;
        case 'routes': if(routesOn!==value)routesButton.click();break;
        case 'labels':setLabels(value);break;
        case 'muted':if(audio.isMuted()!==value)btnMute.click();break;
        case 'lab':if(nnLab.isOpen()!==value)document.getElementById('btn-nn-lab').click();break;
        case 'roster':
          if(value)showOrders(true);
          details.open=value;
          roster.refresh();
          if(value)details.scrollIntoView({block:'nearest'});
          break;
        case 'history':
          if(value){showOrders(true);orderPanel.scrollTop=0;}
          if(orderPanel.classList.contains('expanded')!==value)orderPanel.querySelector('button').click();
          break;
        case 'focus':camera.focus(...focus[value],190);break;
      }
    }
    const hud=sim.readHud(), units=sim.views().units, visible=[];
    for(let i=0;i<hud.renderUnitTotal;i++){
      const offset=i*UNIT_STRIDE_FLOATS;
      const side=units[offset+9],kind=units[offset+8],id=units[offset+12];
      visible.push([id,side?'Red':'Blue',UNIT_NAMES[kind],roster.badge(side,kind,id)]);
    }
    if(Object.keys(actions).length)showToast('Codex · '+Object.keys(actions).join(', '));
    return {training:nnLab.trainingStatus(),paused:hud.paused,speed:SPEED_STEPS[speedIdx],routes:routesOn,labels:labelsOn,
      muted:audio.isMuted(),lab:nnLab.isOpen(),roster:!orderPanel.hidden&&details.open,history:!orderPanel.hidden&&orderPanel.classList.contains('expanded'),
      cameraGoal:[camera.goalX,camera.goalZ],seconds:Math.floor(hud.tickCount/60),
      score:{blue:hud.scoreBlue,red:hud.scoreRed},visibleUnits:visible};
  });

  // HUD element handles
  const scoreBlueEl = document.getElementById('score-blue');
  const scoreRedEl = document.getElementById('score-red');
  const rateBlueEl = document.getElementById('rate-blue');
  const rateRedEl = document.getElementById('rate-red');
  const barBlueEl = document.getElementById('bar-blue');
  const barRedEl = document.getElementById('bar-red');
  const clockEl = document.getElementById('match-clock');
  const reqBlueEl = document.getElementById('req-blue');
  const incomeEl=document.getElementById('credit-income');
  incomeEl.textContent='+'+rules.income+'/s';
  incomeEl.parentElement.title='Credits per simulated second. Enemy destruction awards '+Math.round(rules.killReward*100)+'% of unit cost. Zones earn victory points only.';
  const unitCountsEl = document.getElementById('unit-counts');
  const selTitleEl = document.getElementById('sel-title');
  const selCountEl = document.getElementById('sel-count');
  const selBodyEl = document.getElementById('sel-body');

  function makeStatRow(label, valueText, pct, cls) {
    const row = document.createElement('div');
    row.className = 'stat-row';
    const top = document.createElement('div');
    top.className = 'stat-label';
    const l = document.createElement('span');
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'mono';
    v.textContent = valueText;
    top.append(l, v);

    const track = document.createElement('div');
    track.className = 'stat-track';
    const fill = document.createElement('div');
    fill.className = `stat-bar ${cls}`;
    fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    track.append(fill);
    row.append(top, track);
    return row;
  }

  let lastTime = performance.now();
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsTimer = 0;
  let simMsSmooth = 0.1;
  let hudTick = 0;
  let lastSelectedId = sim.readHud().selectedPrimaryId;
  let lastRefundCount = sim.readHud().supportRefundCount;

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    // Update toast & pings
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) toastEl.hidden = true;
    }
    for (let i = pings.length - 1; i >= 0; i--) {
      pings[i].age += dt * 1.4;
      if (pings[i].age >= 1.0) pings.splice(i, 1);
    }

    // Fixed 60Hz Rust simulation steps
    let hud = sim.readHud();
    simulationLog.record(hud);
    if (!hud.paused && hud.winner < 0 && !mapPicker.isOpen()) {
      accumulator += dt * hud.simSpeed;
      const fixedDt = 1 / 60;
      let steps = 0;
      // Up to 50 ms per frame × 16 speed × 60 ticks/s.
      while (accumulator >= fixedDt && steps < 48) {
        accumulator -= fixedDt;
        steps++;
      }
      if (steps > 0) {
        const t0 = performance.now();
        sim.step(steps);
        const elapsed = performance.now() - t0;
        simMsSmooth = simMsSmooth * 0.88 + elapsed * 0.12;
        hud = sim.readHud();
      }
    }

    if (hud.selectedPrimaryId !== lastSelectedId) {
      lastSelectedId = hud.selectedPrimaryId;
      if (hud.selectedCount > 0) audio.playUnit(hud.selectedKind, 'select');
    }

    if (hud.supportRefundCount > lastRefundCount) {
      lastRefundCount = hud.supportRefundCount;
      const refund = hud.supportRefundLast ?? 0;
      showToast(`HQ buyback (+${Number(refund.toFixed(2))} CP)`);
      addPing(-HQ_X, sim.terrainHeight(-HQ_X, 0), 0, [0.25, 0.96, 0.62], 24.0);
    }

    if (hud.sfxFlags) {
      audio.playFlags(hud.sfxFlags);
      sim.clearSfx();
    }

    // Update RTS camera & render 3D WebGPU scene
    const rect = canvas.getBoundingClientRect();
    let views = sim.views();
    if(camera.onboard){
      const {id,record}=camera.onboard;
      let o=0;
      const end=hud.renderUnitTotal*UNIT_STRIDE_FLOATS;
      while(o<end && views.units[o+12]!==id)o+=UNIT_STRIDE_FLOATS;
      if(o===end || sim.exports.sim_record_id(id)!==record || hud.winner>=0 || renderedSeed!==sim.exports.sim_match_seed()){
        exitView();
        hud=sim.readHud();
        views=sim.views();
      }else camera.updateVehicle(views.units,o,rect.width,rect.height);
    }
    if(!camera.onboard)camera.update(dt, rect.width, rect.height, sim.terrainHeight, input.keys);
    audio.updateRotors(views.units, hud.renderUnitTotal, camera, mapPicker.isOpen() || hud.paused || hud.winner >= 0);
    const unitView = hud.selectedCount === 1;
    const showFog = !!camera.onboard || unitView || fogEnabled;
    if(renderedSeed!==sim.exports.sim_match_seed()){
      renderedSeed=sim.exports.sim_match_seed();
      mapPicker.updateSeed();
      renderer.replaceMap(sim.readObstacles());
      trails.reset();
    }
    renderer.render(camera, views, hud, pings, now * 0.001, showFog);
    if(camera.onboard)vehicleHud.update(camera.onboard,views,hud);
    else drawUnitBadges(views, hud, rect.width, rect.height);

    // Project 3D Zone Pylon pins
    const z = views.zones;
    for (let i = 0; i < NUM_ZONES; i++) {
      const o = i * ZONE_STRIDE_FLOATS;
      const proj = projectToScreen(camera.viewProj, z[o], z[o + 1] + 31.0, z[o + 2], rect.width, rect.height);
      const pin = zonePins[i];
      if (proj && proj.z >= 0 && proj.z <= 1 && proj.x > -40 && proj.x < rect.width + 40 && proj.y > 40 && proj.y < rect.height - 40) {
        pin.hidden = false;
        pin.style.left = `${proj.x}px`;
        pin.style.top = `${proj.y}px`;
        const owner = Math.round(z[o + 4]);
        const contested = z[o + 6] > 0.5;
        pin.className = `zone-pin${owner === 0 ? ' blue' : owner === 1 ? ' red' : ''}${contested ? ' contested' : ''}`;
        const pct = Math.round(Math.abs(z[o + 5]) * 100);
        pin.textContent = contested ? `${ZONE_NAMES[i]} !` : `${ZONE_NAMES[i]} ${pct}%`;
      } else {
        pin.hidden = true;
      }
    }

    // Tick Attack Helicopter Neural Lab (runs fast Rust WASM evolution batches & updates live NN canvas)
    nnLab.tickFrame(hudTick,hud);

    // Draw Minimap & update DOM HUD at ~15Hz for zero DOM thrash
    hudTick++;
    if ((hudTick & 3) === 0) {
      minimap.draw(views, hud, showFog);
      updateHudDom(hud, views, now);
      refreshOrders();
      roster.refresh();
    }

    // FPS telemetry
    fpsFrames++;
    fpsTimer += dt;
    if (fpsTimer >= 0.5) {
      const fps = Math.round(fpsFrames / fpsTimer);
      perfEl.textContent = `${fps} FPS • Rust ${simMsSmooth.toFixed(2)}ms`;
      fpsFrames = 0;
      fpsTimer = 0;
    }
  }

  const extraPools = [
    {name:'Pulse', key:'pulseAmmo', color:'#54e4ff'},
    {name:'Missiles', key:'echoAmmo', color:'#cf96ff'},
  ];
  function drawUnitBadges(views, hud, w, h) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (unitHudCanvas.width !== pw || unitHudCanvas.height !== ph) {
      unitHudCanvas.width = pw;
      unitHudCanvas.height = ph;
    }
    const ctx = unitHudCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    trails.draw(ctx,views,hud,camera.viewProj,w,h,hud.selectedCount===1 || fogEnabled,renderer.backend==='canvas2d-fallback');
    drawBattleEffects(ctx,views,camera.viewProj,sim.terrainHeight,w,h,hud.renderUnitTotal,routesOn);

    const events=views.interceptions;
    for(let i=events.length-6;i>=0;i-=6){
      const age=(hud.tickCount-events[i])/60;
      if(age>1.5)break;
      const x=events[i+1],z=events[i+3];
      const cell=fogCell(x,z);
      if((hud.selectedCount===1||fogEnabled) && !(views.fog[cell]>=200))continue;
      const p=projectToScreen(camera.viewProj,x,events[i+2]+2+age*3,z,w,h);
      if(!p||p.z<0||p.z>1)continue;
      ctx.save();
      ctx.globalAlpha=Math.min(1,(1.5-age)*2);
      ctx.fillStyle='#071924dd';ctx.fillRect(p.x-44,p.y-10,88,17);
      ctx.font='600 11px system-ui';ctx.textAlign='center';ctx.fillStyle='#98eeff';
      ctx.fillText('Intercepted',p.x,p.y+2);
      ctx.restore();
    }
    const total = hud.renderUnitTotal;
    if (total <= 0) return;

    const uArr = views.units;
    const speeds = views.unitSpeeds;
    if(hud.selectedCount===1){
      for(let i=0;i<total;i++){
        const o=i*UNIT_STRIDE_FLOATS;
        if(uArr[o+12]!==hud.selectedPrimaryId)continue;
        drawRanges(ctx,sim,hud.selectedKind,uArr[o],uArr[o+2],camera.viewProj,w,h);
        break;
      }
    }

    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < total; i++) {
      const o = i * UNIT_STRIDE_FLOATS;
      const ux = uArr[o];
      const uy = uArr[o + 1];
      const uz = uArr[o + 2];
      const kind = Math.round(uArr[o + 8]);
      const faction = Math.round(uArr[o + 9]);
      const unitId = Math.round(uArr[o + 12]);

      const sheltered = (uArr[o + 10] & 64) !== 0;
      const yOff = sheltered ? 13 : kind === 1 || kind === 2 ? 9.4 : kind === 3 ? 8.2 : kind >= 4 ? 10.6 : 9.6;
      const proj = projectToScreen(camera.viewProj, ux, uy + yOff, uz, w, h);
      if (!proj || proj.z < 0 || proj.z > 1) continue;
      if (proj.x < 24 || proj.x > w - 24 || proj.y < 52 || proj.y > h - 140) continue;

      if(labelsOn){
        const pilot=roster.badge(faction,kind,unitId);
        const width=Math.min(166,Math.ceil(ctx.measureText(pilot).width)+10);
        const y=proj.y-16-(kind<=1?(kind+1)*3:0);
        ctx.fillStyle='rgba(5,13,23,0.91)';
        ctx.fillRect(proj.x-width/2,y-7,width,14);
        ctx.fillStyle=faction===0?'#78d6ff':'#ff9996';
        ctx.fillText(pilot,proj.x,y,width-8);
      }
      const kmh = kind === 3 ? Number((speeds[unitId] || 0).toFixed(2)) : Math.round(speeds[unitId] || 0);
      const status = unitStatus(uArr[o+10]);
      const cover=views.forests;
      let wooded=false;
      for(let j=0;j<cover.length;j+=3){
        if((ux-cover[j])**2+(uz-cover[j+1])**2<=cover[j+2]**2){wooded=true;break;}
      }
      const label=`#${unitId} · `+(sheltered ? 'Garrison · '+rules.building+'×' : kmh > 0 ? `${status} · ${kmh} km/h` : status)
        +(wooded?' · Forest 2×':'');
      const tw = Math.ceil(ctx.measureText(label).width) + 8;
      const bx = proj.x - tw * 0.5;
      const by = proj.y - 7;

      ctx.fillStyle = kmh > 0 ? 'rgba(7, 13, 24, 0.72)' : 'rgba(7, 13, 24, 0.45)';
      ctx.fillRect(bx, by, tw, 13);
      ctx.fillStyle = status === 'Escape' ? '#ffca80' : faction === 0 ? '#bae6fd' : '#fecaca';
      ctx.fillText(label, proj.x, proj.y - 0.5);
      if (kind <= 1) for (let j=0; j<=kind; j++) {
        const pool = extraPools[j];
        const ratio = views.extraAmmo[2*unitId+j] / sim.preset.data[kind][pool.key];
        const y = by - 4 - j*3;
        ctx.fillStyle = '#09131f';
        ctx.fillRect(proj.x-16,y,32,4);
        ctx.fillStyle = pool.color;
        ctx.fillRect(proj.x-15,y+1,30*ratio,2);
      }
    }
  }

  function updateHudDom(hud, views, now) {
    const single = hud.selectedCount === 1;
    btnFog.textContent = single ? 'Sight ×' : 'Fog';
    btnFog.setAttribute('aria-pressed',String(single || fogEnabled));
    btnFog.title = single ? 'Clear selection and return to team view' : 'Toggle team fog of war';
    btnFog.classList.toggle('active', single || fogEnabled);
    scoreBlueEl.textContent = Math.floor(hud.scoreBlue);
    scoreRedEl.textContent = Math.floor(hud.scoreRed);
    rateBlueEl.textContent = `+${Math.round(hud.rateBlue)} VP/s`;
    rateRedEl.textContent = `+${Math.round(hud.rateRed)} VP/s`;
    barBlueEl.style.width = `${(hud.scoreBlue / rules.points) * 100}%`;
    barRedEl.style.width = `${(hud.scoreRed / rules.points) * 100}%`;

    // Match limits and the simulation log use integer ticks. Accumulated
    // floating-point seconds can show 00:59 at the end of a one-minute match.
    const mins = Math.floor(hud.tickCount / 3600);
    const secs = Math.floor(hud.tickCount / 60) % 60;
    clockEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    reqBlueEl.textContent = Math.floor(hud.reqBlue);
    unitCountsEl.textContent = `${hud.unitsBlue} vs ${hud.unitsRed}`;

    btnPause.textContent = hud.paused ? 'Resume' : 'Pause';
    btnPause.classList.toggle('active', hud.paused);

    // Update production button affordability
    const ride=updateInfantryQuote();
    for (let k = 0; k < prodBtns.length; k++) {
      const price=k===3?ride.cost:UNIT_COSTS[k];
      const slots=k===3?ride.slots:1;
      prodBtns[k].disabled = hud.reqBlue < price || hud.unitsBlue + slots > rules.limit || hud.winner >= 0;
    }

    // Zone cards
    const z = views.zones;
    for (let i = 0; i < NUM_ZONES; i++) {
      const o = i * ZONE_STRIDE_FLOATS;
      const owner = Math.round(z[o + 4]);
      const prog = z[o + 5];
      const contested = z[o + 6] > 0.5;
      zoneCards[i].className = `zone-card${owner === 0 ? ' blue' : owner === 1 ? ' red' : ''}${contested ? ' contested' : ''}`;
      zoneProgs[i].style.width = `${Math.round(Math.abs(prog) * 100)}%`;
      zoneProgs[i].style.background = prog > 0 ? '#38bdf8' : prog < 0 ? '#ff554d' : '#cbd5e1';
    }

    // Selected unit inspector (uses modern replaceChildren())
    if (hud.selectedCount > 0 && hud.selectedKind >= 0) {
      const k = hud.selectedKind;
      selTitleEl.textContent = UNIT_NAMES[k] || 'UNIT';
      let status = 'Hold';
      for (let i = 0; i < hud.renderUnitTotal; i++) {
        const o = i * UNIT_STRIDE_FLOATS;
        if (views.units[o+12] !== hud.selectedPrimaryId) continue;
        status = unitStatus(views.units[o+10]);
        if (status === 'Garrison') selTitleEl.textContent = 'Infantry · 5× armor';
        break;
      }
      selCountEl.textContent = hud.selectedCount > 1 ? `+${hud.selectedCount - 1} more` : `#${hud.selectedPrimaryId}`;
      const speedText = v => k === 3 ? Number(v.toFixed(2)) : Math.round(v);
      const nodes = [
        makeStatRow(
          'Armor / HP',
          `${Math.ceil(hud.selectedHp)} / ${Math.round(hud.selectedMaxHp)}`,
          (hud.selectedHp / Math.max(1, hud.selectedMaxHp)) * 100,
          'hp',
        ),
        makeStatRow(
          k === 7 ? 'Machine gun' : k === 4 ? 'Supply Cargo' : k === 0 ? 'Impact' : k === 1 ? 'Volley' : 'Ammunition',
          `${Math.floor(hud.selectedAmmo)} / ${Math.round(hud.selectedMaxAmmo)}`,
          (hud.selectedAmmo / Math.max(1, hud.selectedMaxAmmo)) * 100,
          'ammo',
        ),
        makeStatRow(
          'Speed',
          `${speedText(hud.selectedSpeedKmh)} / ${speedText(hud.selectedMaxSpeedKmh)} km/h · ${hud.selectedAccelMs2 >= 0 ? '+' : '−'}${Math.abs(hud.selectedAccelMs2).toFixed(1)} m/s²`,
          (hud.selectedSpeedKmh / Math.max(1, hud.selectedMaxSpeedKmh)) * 100,
          'speed',
        ),
      ];
      if (k <= 1) for (let j=0; j<=k; j++) {
        const pool = extraPools[j];
        const n = views.extraAmmo[2*hud.selectedPrimaryId+j];
        const cap = sim.preset.data[k][pool.key];
        const row = makeStatRow(pool.name, Math.floor(n)+' / '+cap, 100*n/cap, pool.key);
        row.querySelector('.stat-bar').style.background = pool.color;
        nodes.splice(2+j,0,row);
      }
      if (k === 0) {
        const grid = document.createElement('div');
        grid.className = 'armor-grid';
        grid.title = 'Artillery damage is halved in addition to the usual armor and cover modifiers.';
        for (const [cls, side, val] of [
          ['front', 'FRONT', '0.45×'],
          ['side', 'SIDE', '1.0×'],
          ['rear', 'REAR', '1.75×'],
          ['top', 'TOP', '1.45×'],
          ['artillery', 'ARTY', '0.5×'],
        ]) {
          const chip = document.createElement('div');
          chip.className = `armor-chip ${cls}`;
          const s = document.createElement('span');
          s.textContent = side;
          const v = document.createElement('strong');
          v.textContent = val;
          chip.append(s, v);
          grid.append(chip);
        }
        nodes.push(grid);
      }
      if (k === 2 || k === 7) {
        nodes.push(
          makeStatRow(
            'Infantry Cargo',
            `${hud.selectedCargo} / ${rules.cargo} Squads`,
            (hud.selectedCargo / rules.cargo) * 100,
            'cargo',
          ),
        );
      }
      const st = document.createElement('div');
      st.className = 'sel-status';
      const order = ORDER_NAMES[hud.selectedOrder];
      st.textContent = `${status} · ${single ? 'Unit sight' : 'Team sight'}`;
      st.title = order || status;
      const senses=document.createElement('div');
      senses.className='sense-values mono';
      const count=sim.exports.sim_direct_count(hud.selectedPrimaryId);
      const hit=sim.exports.sim_recent_hit(hud.selectedPrimaryId);
      const local=sim.exports.sim_local_counts(hud.selectedPrimaryId);
      senses.textContent='Allies within 100 m '+(local&65535)+' · In sight '+count+' · Ahead '+(local>>>16)+' · Recent hit '+Math.round(100*hit)+'%';
      const teamHit=Math.round(100*sim.exports.sim_team_hit_share(0));
      const team=document.createElement('div');
      team.textContent='Team hit in last 5 s · '+teamHit+'%';
      senses.append(team);
      senses.title='Ahead counts visible enemies in the forward 180°. Recent hit fades over five seconds.';
      if(single)nodes.push(rangeLegend(sim,k));
      nodes.push(roster.inspector(hud.selectedPrimaryId),senses,st);
      selBodyEl.className = '';
      selBodyEl.replaceChildren(...nodes);
    } else {
      selTitleEl.textContent = 'NO SELECTION';
      selCountEl.textContent = '';
      selBodyEl.className = 'sel-empty';
      selBodyEl.replaceChildren(
        'Click a unit or drag to select. Right-click to move or follow. Shift queues waypoints.',
      );
    }

    results.update(hud,now,clockEl.textContent);
  }

  // Expose tiny debug hook for automated browser inspection if needed
  window.__rts = { sim, camera, renderer, nnLab };

  document.getElementById('startup').hidden=true;
  document.getElementById('map-open').disabled=false;
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  document.querySelector('#startup strong').textContent='Unable to start game';
  document.querySelector('#startup span').textContent=err.message;
  document.querySelector('.loader').hidden=true;
  const el = document.getElementById('engine-status');
  if (el) el.textContent = `Init error: ${err.message}`;
});
