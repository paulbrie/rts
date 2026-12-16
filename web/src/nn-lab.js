import {trainingStore,resetKey} from './training-store.js';
import {readZoneCounts} from './commander-orders.js';
import {examSeed} from './map-picker.js';
import {NUM_ZONES, MAP_NAME, MAP_KM, wasmUrl, ZONE_NAMES} from './battlefield.js';
import {trainingPlan} from './training-plan.js';
import {createOracle} from './oracle.js';
import {batchReview,trainingReports} from './telemetry.js';
import {createMatchup,createTrainingMatchup,createExamMatchup} from './matchup.js';
import {upgradeWeights,pilotModes,networkModes,networkNames,networks,snapshotNetwork,deployNetwork,summarizeExam,networkLabel,networkDefaults} from './network-library.js';
// Armata-inspired Strategic Commander & Per-Unit Neural Network Tuning Lab
// Pro Analytics Suite:
//   - Fitness Curve with Min–Best spread band & Champion peak reference
//   - Champion 7-Term Reward Attribution breakdown
//   - Population Fitness Distribution (Elites / Breeding Pool / Culled)
//   - Synaptic Weight Matrix Heatmap (W1 & W2) + Weight Health stats
//   - Sensor / Input Feature Importance (L1 synaptic norm)
//   - Automated Training Coach diagnostics & Per-Seed Exam breakdown
//   - Live 21->H->12 / 20->H->6 Neural Activations + Strategic Command Dispatch Log
//   - Full lossless localStorage persistence across reloads

import { UNIT_NAMES, UNIT_STRIDE_FLOATS } from './wasm-bridge.js';
import { tuneMutation, restoreMutation } from './auto-tune.js';
import { createWorkerPool } from './worker-pool.js';



const UI_STORAGE_KEY = 'frontier_nn_ui_v1';

const UNIT_SHORT = ['Tank', 'Atk Heli', 'Trans', 'Infantry', 'Support', 'Mob AA', 'Artillery','Stryker'];

const CMD_INPUT_LABELS = [
  'Score Diff', 'CP Budget', 'My Force', 'Spotted Red',
  'Slot 1 Prog', 'Slot 2 Prog', 'Slot 3 Prog',
  'Slot 1 Thr', 'Slot 2 Thr', 'Slot 3 Thr',
  'My Armor', 'My Air', 'My Inf', 'My Support', 'My AA/Art',
  'Red Armor', 'Red Air', 'Red AA/Art',
  'Army Ammo', 'Army HP', 'Team hit %',
];

const CMD_OUTPUT_LABELS = [
  'Focus 1', 'Focus 2', 'Focus 3', 'Aggression', 'Logistics',
  'Buy Tank', 'Buy Heli', 'Buy Trans', 'Buy Inf', 'Buy Supp', 'Buy AA', 'Buy Arty',
];

const HELI_INPUT_LABELS = [
  'HP', 'Ammo', 'Armor X', 'Armor Z', 'Armor Dist',
  'AA Threat X', 'AA Threat Z', 'AA Dist',
  'Support X', 'Support Z', 'Support Dist',
  'Zone X', 'Zone Z', 'Zone Dist', 'AA Density', 'Escort', 'In sight', 'Recent hit', 'Allies 100m', 'Ahead',
];

const HELI_OUTPUT_LABELS = [
  'Vector X', 'Vector Z', 'Strike/Kite', 'Evade AA', 'Rearm Urge', 'Armor Focus',
];

const MODE_META = {
  commander: {
    kicker: 'COMMANDER NEURAL LAB • ARMATA TINY-NET',
    title: 'Strategic Commander Brain',
    netTitle: 'COMMANDER · 21 → H → 12 · FIRST ZONE GROUP',
    netRate: '1 Hz Fog-Gated',
    canvasHeight: 258,
    inLabels: CMD_INPUT_LABELS,
    outLabels: CMD_OUTPUT_LABELS,
    scenarios: [
      { value: 0, label: NUM_ZONES+'-Zone Skirmish (25s)' },
      { value: 1, label: 'Theater Campaign (45s)' },
    ],
    hiddenOpts: [
      { value: 8, label: '8 (284 weights)' },
      { value: 12, label: '12 (420 weights)' },
      { value: 16, label: '16 (556 weights)' },
    ],
    popOpts: [6, 12, 20, 32, 48],
    tickOpts: [
      { value: 900, label: '15s (900 ticks)' },
      { value: 1500, label: '25s (1500 ticks)' },
      { value: 2400, label: '40s (2400 ticks)' },
    ],
    sliders: [
      { key: 'wZoneControl', label: 'Zone Control', min: 0, max: 100, step: 1 },
      { key: 'wScoreLead', label: 'Victory Score Lead', min: 0, max: 80, step: 1 },
      { key: 'wAttrition', label: 'Enemy Attrition', min: 0, max: 80, step: 1 },
      { key: 'wSurvival', label: 'Army Survival', min: 0, max: 80, step: 1 },
      { key: 'wEconomy', label: 'Economy & Logistics', min: 0, max: 60, step: 1 },
      { key: 'wWinBonus', label: 'Outright Win Bonus', min: 0, max: 150, step: 5 },
    ],
    presets: [
      {
        btn: 'Balanced',
        label: 'Balanced Combined-Arms',
        vals: { wZoneControl: 45, wScoreLead: 32, wAttrition: 24, wSurvival: 26, wEconomy: 14, wWinBonus: 80 },
      },
      {
        btn: 'Blitzkrieg',
        label: NUM_ZONES+'-Zone Blitzkrieg',
        vals: { wZoneControl: 85, wScoreLead: 50, wAttrition: 14, wSurvival: 16, wEconomy: 10, wWinBonus: 130 },
      },
      {
        btn: 'Attrition',
        label: 'Attrition & Logistics',
        vals: { wZoneControl: 30, wScoreLead: 20, wAttrition: 65, wSurvival: 58, wEconomy: 36, wWinBonus: 60 },
      },
    ],
  },
  'attack-heli': {
    kicker: 'UNIT NEURAL LAB • EVOLUTIONARY TRAINING',
    title: 'Attack Helicopter Brain',
    netTitle: 'LIVE PILOT BRAIN (20 → H → 6 MLP)',
    netRate: '10 Hz Inference',
    canvasHeight: 224,
    inLabels: HELI_INPUT_LABELS,
    outLabels: HELI_OUTPUT_LABELS,
    scenarios: [
      { value: 0, label: 'Armor Hunt vs AA Drill (Fast)' },
      { value: 1, label: 'Full '+MAP_NAME+' '+NUM_ZONES+'-Zone Battle' },
    ],
    hiddenOpts: [
      { value: 8, label: '8 (222 weights)' },
      { value: 12, label: '12 (330 weights)' },
      { value: 16, label: '16 (438 weights)' },
    ],
    popOpts: [6, 12, 24, 36, 48],
    tickOpts: [
      { value: 600, label: '10s (600 ticks)' },
      { value: 900, label: '15s (900 ticks)' },
      { value: 1500, label: '25s (1500 ticks)' },
    ],
    sliders: [
      { key: 'wArmorKill', label: 'Armor / Tank Kills', min: 0, max: 100, step: 1 },
      { key: 'wDamage', label: 'Damage Dealt (per 100)', min: 0, max: 40, step: 1 },
      { key: 'wSurvival', label: 'AA Evasion & Survival', min: 0, max: 80, step: 1 },
      { key: 'wResupply', label: 'Rearm / Repair Discipline', min: 0, max: 60, step: 1 },
      { key: 'wZoneScore', label: 'Zone Control & Score', min: 0, max: 50, step: 1 },
      { key: 'wStandoff', label: 'Stand-Off Kiting Range', min: 0, max: 40, step: 1 },
    ],
    presets: [
      {
        btn: 'Balanced',
        label: 'Balanced Gunship',
        vals: { wArmorKill: 45, wDamage: 14, wSurvival: 35, wResupply: 22, wZoneScore: 18, wStandoff: 12 },
      },
      {
        btn: 'Tank Hunter',
        label: 'Stand-Off Tank Hunter',
        vals: { wArmorKill: 75, wDamage: 22, wSurvival: 28, wResupply: 16, wZoneScore: 10, wStandoff: 26 },
      },
      {
        btn: 'Hit & Rearm',
        label: 'Cautious Hit & Rearm',
        vals: { wArmorKill: 35, wDamage: 12, wSurvival: 68, wResupply: 48, wZoneScore: 15, wStandoff: 28 },
      },
    ],
  },
};

for (const mode of pilotModes.filter(m=>m!=='attack-heli')) {
  const template = MODE_META['attack-heli'];
  const labels = ['Arrivals within 10 m','Average progress','Health retained','Time stopped at goal','Bravo control','Goal proximity'];
  MODE_META[mode] = {...template, title:networkNames[mode]+' · Navigation',
    scenarios:[{value:0,label:'Bravo arrival and hold' },template.scenarios[1]],
    inLabels:['Goal X','Goal Z','Distance','Velocity X','Velocity Z','Heading X','Heading Z','Surface','Health','Supply','Control','Map X','Map Z','Size','Speed','Bias','In sight','Recent hit','Allies 100m','Ahead'],
    outLabels:['Offset X','Offset Z','Stride','Correction','Stop radius','Turn'],
    sliders:template.sliders.map((f,i)=>({...f,label:labels[i]})),
    presets:['Balanced','Arrival','Hold'].map((label,i)=>({btn:label,label,
      vals:Object.fromEntries(template.sliders.map((f,j)=>[f.key,[[45,30,20,25,15,20],[70,40,10,5,10,30],[20,20,30,60,25,40]][i][j]]))})),
  };
}

for(const meta of Object.values(MODE_META)){
  meta.sliders.push({key:'wCapture',label:'Zone capture · pts each',min:0,max:150,step:1});
}

export function createNnLab({ mapPicker, library, libraryError, sim, camera, showToast, onPilotToggle, startMatch, endMatch }) {
  const drawer = document.getElementById('nn-lab-drawer');
  const toggleBtn = document.getElementById('btn-nn-lab');
  const expandBtn = document.getElementById('btn-expand-nn-lab');
  const closeBtn = document.getElementById('btn-close-nn-lab');

  const kickerEl = document.getElementById('nn-kicker');
  const titleEl = document.getElementById('nn-brain-title');
  const netTitleEl = document.getElementById('nn-net-title');
  const netRateEl = document.getElementById('nn-net-rate');

  const btnTrain = document.getElementById('nn-btn-train');
  const generationButtons = drawer.querySelectorAll('[data-generations]');
  const btnWatch = document.getElementById('nn-btn-watch');
  const btnExam = document.getElementById('nn-btn-exam');
  const btnDeploy = document.getElementById('nn-btn-deploy');
  const btnReset = document.getElementById('nn-btn-reset');
  const btnExport = document.getElementById('nn-btn-export');
  const btnImport = document.getElementById('nn-btn-import');
  const fileInput = document.getElementById('nn-file-input');

  const fitnessCanvas = document.getElementById('nn-fitness-chart');
  const popCanvas = document.getElementById('nn-pop-chart');
  const weightCanvas = document.getElementById('nn-weight-canvas');
  const netCanvas = document.getElementById('nn-net-canvas');
  const fitMetaEl = document.getElementById('nn-fit-meta');
  const popMetaEl = document.getElementById('nn-pop-meta');
  const rewardMetaEl = document.getElementById('nn-reward-meta');
  const rewardBarsEl = document.getElementById('nn-reward-bars');
  const weightStatsEl = document.getElementById('nn-weight-stats');
  const importanceBarsEl = document.getElementById('nn-importance-bars');
  const coachBoxEl = document.getElementById('nn-coach-box');
  const intentEl = document.getElementById('nn-intent');
  const dispatchLogEl = document.getElementById('nn-dispatch-log');
  const genBadgeEl = document.getElementById('nn-gen-badge');
  const progFillEl = document.getElementById('nn-eval-fill');
  const coresTitleEl = document.getElementById('nn-cores-title');
  const coresSummaryEl = document.getElementById('nn-cores-summary');
  const coresLedsEl = document.getElementById('nn-cores-leds');
  const metricsEl = document.getElementById('nn-metrics-grid');
  const examEl = document.getElementById('nn-exam-box');
  const examSeedsEl = document.getElementById('nn-exam-seeds');

  const scenarioSel = document.getElementById('nn-scenario');
  const hiddenSel = document.getElementById('nn-hidden');
  const popSel = document.getElementById('nn-pop');
  const matchEnd=document.getElementById('nn-match-end');
  const heliEnd=document.getElementById('nn-heli-end');
  const fullMatch=document.getElementById('nn-full-match');
  const fullModes=new Set();
  const matchLimit=(sim.preset.data[7].minutes||30)*3600;
  // A solo navigation drill has no opposing team. A custom unit lineup
  // needs a battle, even when the user keeps the short evaluation timer.
  const lineupBattle=mode=>mode!=='commander' && opponents.custom;
  const endPolicy=(mode,battle=lineupBattle(mode))=>fullModes.has(mode)
    ? {fullMatch:true,scenario:1,evalTicks:matchLimit,matchEnd:true,heliStop:0}
    : {...(battle?{scenario:1}:{}),fullMatch:false,matchEnd:matchEnd.checked,heliStop:mode==='attack-heli'?Number(heliEnd.value):0};
  fullMatch.onchange=()=>{
    if(fullMatch.checked)fullModes.add(activeMode);
    else fullModes.delete(activeMode);
    syncControlsForMode();
    saveUiState();
  };
  matchEnd.onchange=heliEnd.onchange=()=>saveUiState();
  const ticksSel = document.getElementById('nn-ticks');
  const workersEl = document.getElementById('nn-workers');
  const workersVal = document.getElementById('nn-workers-val');
  const elitesEl = document.getElementById('nn-elites');
  const elitesVal = document.getElementById('nn-elites-val');
  const autoTuneEl = document.getElementById('nn-auto-tune');
  const tuneValues = document.getElementById('nn-tune-values');
  const mutRateEl = document.getElementById('nn-mut-rate');
  const mutRateVal = document.getElementById('nn-mut-rate-val');
  const mutSigmaEl = document.getElementById('nn-mut-sigma');
  const mutSigmaVal = document.getElementById('nn-mut-sigma-val');
  const presetBtns = [...document.querySelectorAll('.nn-preset-btn')];
  const unitTabs = [...document.querySelectorAll('.nn-unit-tab[data-unit]')];
  const oracle=createOracle(sim,library);

  const cmdCfg = {
    scenario: 0,
    wCapture: 0,
    popSize: 20,
    hiddenSize: 12,
    eliteCount: 4,
    evalTicks: 1500,
    mutationRate: 0.16,
    mutationSigma: 0.28,
    wZoneControl: 45,
    wScoreLead: 32,
    wAttrition: 24,
    wSurvival: 26,
    wEconomy: 14,
    wWinBonus: 80,
  };

  let heliCfg = {
    scenario: 0,
    wCapture: 0,
    popSize: 24,
    hiddenSize: 12,
    eliteCount: 4,
    evalTicks: 900,
    mutationRate: 0.18,
    mutationSigma: 0.30,
    wArmorKill: 45,
    wDamage: 14,
    wSurvival: 35,
    wResupply: 22,
    wZoneScore: 18,
    wStandoff: 12,
  };

  const initialPilotConfig = {...heliCfg};
  let pilot = 'attack-heli';
  const loaded = new Map([[pilot,heliCfg]]);
  let activeMode = 'commander';
  let trainingMode = null;
  let generationsLeft = 0;
  let plan=null;
  const planCount=document.getElementById('plan-count');
  const planStart=document.getElementById('plan-start');
  const planBar=document.getElementById('plan-progress');
  const planStatus=document.getElementById('plan-status');
  function displayPlan(state){
    if(!plan)return;
    const p=plan.status();
    planBar.max=p.total;
    planBar.value=p.completed;
    planStatus.textContent=networkNames[trainingMode]+' · '+state+' · '+p.completed+'/'+p.total+' · Batch '+p.batch+'/'+p.batches;
    if(state==='Running')toggleBtn.dataset.progress=p.completed+'/'+p.total;
    else delete toggleBtn.dataset.progress;
  }
  let cmdActiveInWorld = false;
  let heliActiveInWorld = false;
  let isExpanded = false;
  let genInFlight = false;
  let examRunning = false;

  // True multi-core Rust WASM Web Worker Pool!
  const checkpoints=trainingStore(localStorage,sim.preset.id);
  const resetAll=document.getElementById('reset-training');
  const resetConfirm=document.getElementById('reset-confirm');
  const resetState=document.getElementById('reset-state');
  const workerPool = createWorkerPool(sim.wasmModule,sim.preset.data);
  let run,review,lineup;
  const reports=trainingReports('frontier_reports_v1_'+sim.preset.id);
  function recordRun(mode, start=false) {
    if (start) {run = crypto.randomUUID();review=batchReview(mode);resetState.textContent='All presets in this browser';}
    const st = mode === 'commander' ? sim.readCmdTrainerStatus() : sim.readTrainerStatus();
    fetch('./api/settings', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'run',run,id:sim.preset.id,mode,generation:st.generation,
        score:st.bestFitness,config:{...curCfg(),...endPolicy(mode),controllers:lineup.controllers}})
    }).then(res=>{ if(!res.ok) throw Error('Run logging failed'); })
      .catch(()=>showToast('Could not save training history'));
  }
  let workerCount = workerPool.defaultWorkers;
  if (workersEl) {
    workersEl.min = '1';
    workersEl.max = String(workerPool.maxHardwareCores);
    workersEl.value = String(workerCount);
  }
  if (workersVal) {
    workersVal.textContent = `${workerCount} / ${workerPool.maxHardwareCores} cores`;
  }
  if (coresTitleEl) {
    coresTitleEl.textContent = `MULTI-CORE WASM POOL (${workerPool.maxHardwareCores} CPU THREADS)`;
  }

  let lastCmdSeq = -1;
  const dispatchEntries = [];

  const curCfg = () => (activeMode === 'commander' ? cmdCfg : heliCfg);

  function notifyPilotState() {
    onPilotToggle?.({ matchup:matchup.active, cmdOn: cmdActiveInWorld, heliOn: heliActiveInWorld });
  }

  function applyExpanded(exp) {
    isExpanded = !!exp;
    drawer.classList.toggle('expanded', isExpanded);
    if (expandBtn) expandBtn.textContent = isExpanded ? 'Compact ⤡' : 'Expand ⤢';
  }

  const matchup=createMatchup(sim,library,(size,seed)=>{
    cmdActiveInWorld=heliActiveInWorld=false;
    lastCmdSeq=-1;
    dispatchEntries.length=0;
    saveUiState();
    syncControlsForMode();
    startMatch(size,seed);
  },endMatch,mapPicker);
  const opponents=createTrainingMatchup(sim.preset.id,library,matchup,syncControlsForMode);
  const examSetup=createExamMatchup(sim.preset.id,library,matchup,opponents,sim);
  const examDescription=document.getElementById('nn-exam-lineup');
  let activeExam,examPool,displayedExam;
  function prepareLineup(){
    try{lineup=opponents.snapshot();return true;}
    catch(err){showToast(err.message);return false;}
  }
  const choices = {};
  const exams = new Map();
  const candidate=document.getElementById('exam-candidate');
  const saveNet = document.getElementById('net-save');
  const netName = document.getElementById('net-name');
  const note = document.getElementById('net-note');
  const drafts = {};
  const live = mode=>mode==='commander'?cmdActiveInWorld:mode===pilot && heliActiveInWorld;
  const selected = mode=>library.find(n=>n.mode===mode && n.id===choices[mode]);
  const title = n=>n ? [networkLabel(n),'Gen '+n.generation,n.hidden+' hidden'].filter(Boolean).join(' · ') : 'Current champion';
  const deployed={};
  function deploy(mode){
    deployNetwork(sim,mode,selected(mode));
    deployed[mode]=selected(mode) || snapshotNetwork(sim,mode,networkDefaults[mode]);
    if(mode==='commander'){ lastCmdSeq=-1; dispatchEntries.length=0; }
  }
  function versionLabel(){
    const n=selected(activeMode);
    const options=library.filter(item=>item.mode===activeMode).map(item=>{
      const opt=new Option(title(item),item.id);
      opt.title=item.created+' UTC · '+item.preset+' v'+item.presetVersion;
      return opt;
    });
    candidate.replaceChildren(new Option(networkDefaults[activeMode]+' · current champion',''),...options);
    candidate.value=String(n?.id??'');
    candidate.title=title(n);
    btnWatch.textContent=n?'Watch v'+n.version:'Watch champion';
    btnWatch.title=title(n);
    examSetup.refresh(activeMode,examRunning,n?networkLabel(n):'Champion');
    candidate.disabled=btnReset.disabled=resetAll.disabled=examRunning;
    if(workersEl)workersEl.disabled=examRunning;
    saveNet.textContent='Save '+(activeMode==='commander'?'Commander':UNIT_SHORT[pilotModes.indexOf(pilot)])+' champion';
    netName.placeholder='Network name (default '+networkDefaults[activeMode]+')';
    netName.value=drafts[activeMode]||'';
    note.textContent=libraryError?'Version storage unavailable. Reload to retry.':'';
  }
  function choose(mode,id){
    choices[mode]=id;
    if(live(mode))deploy(mode);
    versionLabel();
    saveUiState();
    updateUi();
  }
  candidate.onchange=()=>choose(activeMode,Number(candidate.value));
  netName.oninput=()=>{ drafts[activeMode]=netName.value; };
  saveNet.onclick=async()=>{
    const mode=activeMode;
    saveNet.disabled=true;
    try {
      const snap=snapshotNetwork(sim,mode,netName.value.trim()||networkDefaults[mode]);
      const saved=await networks(snap);
      library.unshift(saved);
      matchup.refresh();
      opponents.refresh();
      drafts[mode]='';
      choose(mode,saved.id);
      showToast(networkNames[mode]+' saved · '+title(saved));
    } catch(e){ note.textContent=e.message; }
    finally {saveNet.disabled=false;}
  };
  function populateSelect(sel, opts, currentVal) {
    const nodes = opts.map((o) => {
      const opt = document.createElement('option');
      const v = typeof o === 'object' ? o.value : o;
      opt.value = String(v);
      opt.textContent = typeof o === 'object' ? o.label : String(o);
      if (v === currentVal) opt.selected = true;
      return opt;
    });
    sel.replaceChildren(...nodes);
  }

  function syncControlsForMode() {
    opponents.refresh(activeMode,!!trainingMode);
    versionLabel();
    const m = MODE_META[activeMode];
    const c = curCfg();

    kickerEl.textContent = m.kicker;
    titleEl.textContent = m.title;
    netTitleEl.textContent = m.netTitle;
    netRateEl.textContent = m.netRate;
    netCanvas.height = m.canvasHeight;
    dispatchLogEl.hidden = activeMode !== 'commander';

    for (let i = 0; i < 7; i++) {
      const s = m.sliders[i];
      const lbl = document.getElementById(`nn-w-${i}-lbl`);
      const val = document.getElementById(`nn-w-${i}-val`);
      const inp = document.getElementById(`nn-w-${i}`);
      if (lbl) lbl.textContent = s.label;
      if (inp) {
        inp.min = String(s.min);
        inp.max = String(s.max);
        inp.step = String(s.step);
        inp.value = String(c[s.key]);
      }
      if (val) val.textContent = `${Math.round(c[s.key])}`;
    }

    for (let i = 0; i < presetBtns.length; i++) {
      presetBtns[i].textContent = m.presets[i]?.btn ?? '';
    }

    const full=fullModes.has(activeMode);
    fullMatch.checked=full;
    fullMatch.disabled=!!trainingMode||examRunning;
    ticksSel.disabled=full||fullMatch.disabled;
    scenarioSel.disabled=ticksSel.disabled||lineupBattle(activeMode);
    document.getElementById('nn-end-note').textContent=full
      ? 'Training and exams run to victory or '+(sim.preset.data[7].minutes?sim.preset.data[7].minutes+' min on the match clock.':'a 30 min safety limit (match clock off).')+' Longer trials take more time.'
      : 'Training and exams end at the first enabled condition or the evaluation time limit.';
    populateSelect(scenarioSel,full?[{value:1,label:'Full '+NUM_ZONES+'-zone match'}]:m.scenarios,(full||lineupBattle(activeMode))?1:c.scenario);
    populateSelect(hiddenSel, m.hiddenOpts, c.hiddenSize);
    populateSelect(popSel, m.popOpts, c.popSize);
    document.getElementById('nn-loss-row').hidden=activeMode!=='attack-heli';
    matchEnd.disabled=heliEnd.disabled=full||fullMatch.disabled;
    matchEnd.parentElement.hidden=full;
    if(full)document.getElementById('nn-loss-row').hidden=true;
    populateSelect(ticksSel,full?[{value:matchLimit,label:'Until match ends'}]:m.tickOpts,full?matchLimit:c.evalTicks);

    const eliteLimit=Math.min(8,Math.floor(c.popSize/2));
    c.eliteCount=Math.min(c.eliteCount,eliteLimit);
    if (elitesEl) {
      elitesEl.max=String(eliteLimit);
      elitesEl.value=String(c.eliteCount);
    }
    if (elitesVal) elitesVal.textContent = String(c.eliteCount);
    autoTuneEl.checked = c.autoTune !== false;
    tuneValues.textContent = `σ ${c.mutationSigma.toFixed(2)} · ${Math.round(c.mutationRate * 100)}%`;
    mutRateEl.value = String(c.mutationRate);
    mutRateVal.textContent = `${Math.round(c.mutationRate * 100)}%`;
    mutSigmaEl.value = String(c.mutationSigma);
    mutSigmaVal.textContent = c.mutationSigma.toFixed(2);

    const isTrainingHere = trainingMode === activeMode;
    btnTrain.textContent = isTrainingHere ? 'Pause Training' : 'Train Evolution';
    btnTrain.classList.toggle('active', isTrainingHere);
    planStart.textContent=trainingMode?'Stop training':'Start auto';
    planCount.disabled=!!trainingMode||examRunning;
    planStart.disabled=btnTrain.disabled=examRunning;
    for(const button of generationButtons)button.disabled=!!trainingMode||examRunning;

    if (activeMode === 'commander') {
      btnDeploy.textContent = cmdActiveInWorld ? 'Commander NN: ON' : 'Commander NN: OFF';
      btnDeploy.classList.toggle('active', cmdActiveInWorld);
    } else {
      btnDeploy.textContent = heliActiveInWorld ? 'Unit NN Pilot: ON' : 'Unit NN Pilot: OFF';
      btnDeploy.classList.toggle('active', heliActiveInWorld);
    }

    for (const tab of unitTabs) {
      const current = !oracle.active && tab.dataset.unit === activeMode;
      tab.classList.toggle('active', current);
      tab.setAttribute('aria-selected', String(current));
      tab.querySelector('small').textContent = tab.dataset.unit===trainingMode ? 'TRAIN' : current ? 'ACTIVE' : 'READY';
    }
  }

  function stopParallelTraining() {
    if(plan){
      displayPlan('Stopped');
      planCount.value=String(plan.status().remaining);
      plan=null;
    }
    if(trainingMode&&!plan&&generationsLeft===0){
      planStatus.textContent='Continuous training stopped';
      planBar.value=0;
    }
    delete toggleBtn.dataset.progress;
    trainingMode = null;
    generationsLeft = 0;
    genInFlight = false;
    workerPool.cancelAll();
  }

  function applyTuning(mode) {
    const cmd = mode === 'commander';
    const cfg = cmd ? cmdCfg : heliCfg;
    const status = cmd ? sim.readCmdTrainerStatus() : sim.readTrainerStatus();
    if (!tuneMutation(cfg, status)) return false;
    if (cmd) sim.setCmdTrainerConfig(cfg);
    else sim.setTrainerConfig(cfg);
    if (mode === activeMode) syncControlsForMode();
    return true;
  }

  function dispatchParallelGeneration(mode) {
    if (genInFlight || trainingMode !== mode) return;
    // Also check restored runs, including a saved champion already stalled.
    if (applyTuning(mode)) saveToLocalStorage(mode);
    genInFlight = true;
    let trace,elapsedTicks;
    const cfgCopy = {...(mode === 'commander'?cmdCfg:heliCfg),...endPolicy(mode)};
    const popN = Math.max(6, Math.min(48, cfgCopy.popSize));
    const hiddenSize = cfgCopy.hiddenSize;

    sim.beginParallelGen(mode);
    const [seedLo, seedHi] = sim.getGenSeed(mode);
    const runEpoch = workerPool.getEpoch();

    for (let idx = 0; idx < popN; idx++) {
      const weights = sim.copyPopCandidateWeights(mode, idx);
      workerPool
        .enqueue({ mode, idx, hiddenSize, seedLo, seedHi, cfg: cfgCopy, weights, teams:lineup.teams })
        .then((msg) => {
          if (msg.epoch !== runEpoch || trainingMode !== mode) return;
          if(msg.idx===0){trace=msg.trace;elapsedTicks=msg.elapsedTicks;}
          const finishedGen = sim.submitParallelEval(mode, msg.idx, msg.result);
          if (finishedGen) {
            recordRun(mode);
            const st=mode==='commander'?sim.readCmdTrainerStatus():sim.readTrainerStatus();
            review?.observe({generation:st.generation,trace});
            reports.add({run,mode,controllers:lineup.controllers,generation:st.generation,bestFitness:st.bestFitness,averageFitness:st.avgFitness,
              seedLo:seedLo>>>0,seedHi:seedHi>>>0,scenario:cfgCopy.scenario,evalTicks:cfgCopy.evalTicks,...endPolicy(mode),candidate0Ticks:elapsedTicks,trace});
            genInFlight = false;
            applyTuning(mode);
            saveToLocalStorage(mode);
            if(plan){
              const boundary=plan.commit();
              generationsLeft=plan.status().remaining;
              displayPlan(generationsLeft?'Running':'Complete');
              if(boundary){
                if(review && mode==='attack-heli'){
                  window.dispatchEvent(new CustomEvent('flight-review',{detail:review.summary()}));
                }
                if(generationsLeft)recordRun(mode,true);
                else{
                  plan=null;
                  trainingMode=null;
                  showToast('Training complete · Gen '+st.generation);
                  syncControlsForMode();
                }
              }
            }
            if(trainingMode===mode)dispatchParallelGeneration(mode);
          }
          updateUi();
        })
        .catch((err) => {
          if (runEpoch !== workerPool.getEpoch()) return;
          console.error('Worker eval error:', err);
          stopParallelTraining();
          syncControlsForMode();
          showToast('Training paused · '+(err.message || 'Worker error'));
        });
    }
  }

  async function runParallelExam(mode, runs = 5) {
    if (examRunning) return;
    const epoch=checkpoints.epoch;
    try{activeExam=examSetup.snapshot();}
    catch(err){showToast(err.message);return;}
    if(trainingMode) {
      saveToLocalStorage(trainingMode);
      stopParallelTraining();
      syncControlsForMode();
    }
    examRunning = true;
    syncControlsForMode();
    btnExam.disabled = true;
    btnExam.textContent = 'Running Exam...';
    const t0 = performance.now();
    try {
      const baseCfg = mode === 'commander' ? { ...cmdCfg } : { ...heliCfg };
      const examCfg = {
        ...baseCfg,
        evalTicks: mode === 'commander' ? Math.max(baseCfg.evalTicks, 1800) : 1200,
        ...endPolicy(mode,activeExam.battle),
      };
      const test=selected(mode);
      const weights = test ? new Float32Array(test.weights) : sim.copyBestWeightsForExam(mode);
      examCfg.hiddenSize = test?.hidden ?? baseCfg.hiddenSize;
      if(activeExam.km!==MAP_KM){
        const response=await fetch(wasmUrl(activeExam.km));
        if(!response.ok)throw Error('Cannot load the selected exam map.');
        const module=await WebAssembly.compile(await response.arrayBuffer());
        examPool=createWorkerPool(module,sim.preset.data,Math.min(workerCount,runs));
      }
      const promises = [];
      for (let r = 0; r < runs; r++) {
        const {seedLo,seedHi}=examSeed(mode,r,activeExam.first);
        promises.push(
          (examPool??workerPool).enqueue({
            mode,
            idx: r,
            hiddenSize: examCfg.hiddenSize,
            seedLo,
            seedHi,
            cfg: examCfg,
            teams:activeExam.teams,
            weights,
          }),
        );
      }
      const settled = await Promise.all(promises);
      if(epoch!==checkpoints.epoch)return;
      settled.sort((a, b) => a.idx - b.idx);
      const results=settled.map(s=>s.result);
      const st=summarizeExam(mode,results);
      const {km,label,details,first}=activeExam;
      const seeds=first==null?'Default seed set':Array.from({length:runs},(_,i)=>examSeed(mode,i,first).seedLo).join(', ');
      exams.set(test?.id??mode,{...(test?st:{}),km,label,first,detailsText:details+'\nSeeds · '+seeds});
      if(!test){
        sim.applyParallelExamResults(mode,results);
        saveToLocalStorage(mode);
      }
      updateUi();
      const ms = Math.round(performance.now() - t0);

      showToast(
        `${networkNames[mode]} ${title(test)} exam (${runs} seeds on ${Math.min(workerCount,runs)} cores in ${ms}ms): ${Math.round(st.examWinRate * 100)}% Win Rate`,
      );
    } catch (err) {
      showToast(`Exam failed: ${err.message}`);
    } finally {
      examRunning = false;
      examPool?.destroy();
      examPool=activeExam=undefined;
      syncControlsForMode();
      btnExam.disabled = false;
      btnExam.textContent = 'Run Exam (5 Seeds)';
    }
  }

  function pushConfig(mode = activeMode) {
    if (mode === 'commander') {
      sim.setCmdTrainerConfig(cmdCfg);
    } else {
      sim.setTrainerConfig(heliCfg);
    }
    saveToLocalStorage(mode);
    updateUi();
  }

  for (let i = 0; i < 7; i++) {
    const inp = document.getElementById(`nn-w-${i}`);
    const val = document.getElementById(`nn-w-${i}-val`);
    inp?.addEventListener('input', () => {
      const s = MODE_META[activeMode].sliders[i];
      curCfg()[s.key] = Number(inp.value);
      if (val) val.textContent = `${Math.round(curCfg()[s.key])}`;
      pushConfig();
    });
  }

  workersEl?.addEventListener('input', () => {
    workerCount = Number(workersEl.value);
    workerPool.resize(workerCount);
    if (workersVal) workersVal.textContent = `${workerCount} / ${workerPool.maxHardwareCores} cores`;
    saveUiState();
    updateUi();
  });

  elitesEl?.addEventListener('input', () => {
    curCfg().eliteCount = Number(elitesEl.value);
    elitesVal.textContent = String(curCfg().eliteCount);
    pushConfig();
  });
  autoTuneEl.addEventListener('change', () => {
    const cfg = curCfg();
    cfg.autoTune = autoTuneEl.checked;
    if (!cfg.autoTune) restoreMutation(cfg);
    else if (!genInFlight) applyTuning(activeMode);
    syncControlsForMode();
    pushConfig();
  });

  function manualMutation() {
    const cfg = curCfg();
    cfg.autoTune = false;
    delete cfg.tuning;
    autoTuneEl.checked = false;
    tuneValues.textContent = `σ ${cfg.mutationSigma.toFixed(2)} · ${Math.round(cfg.mutationRate * 100)}%`;
    pushConfig();
  }

  mutRateEl?.addEventListener('input', () => {
    curCfg().mutationRate = Number(mutRateEl.value);
    mutRateVal.textContent = `${Math.round(curCfg().mutationRate * 100)}%`;
    manualMutation();
  });
  mutSigmaEl?.addEventListener('input', () => {
    curCfg().mutationSigma = Number(mutSigmaEl.value);
    mutSigmaVal.textContent = curCfg().mutationSigma.toFixed(2);
    manualMutation();
  });

  scenarioSel?.addEventListener('change', (e) => {
    curCfg().scenario = Number(e.target.value);
    pushConfig();
  });
  hiddenSel?.addEventListener('change', (e) => {
    if (trainingMode === activeMode) {
      stopParallelTraining();
    }
    const c = curCfg();
    restoreMutation(c);
    c.hiddenSize = Number(e.target.value);
    pushConfig();
    syncControlsForMode();
    const st = activeMode === 'commander' ? sim.readCmdTrainerStatus() : sim.readTrainerStatus();
    const arch = activeMode === 'commander' ? `21 → ${c.hiddenSize} → 12` : `20 → ${c.hiddenSize} → 6`;
    showToast(`Topology updated: ${arch} (${st.weightCount} weights)`);
  });
  popSel?.addEventListener('change', (e) => {
    if(trainingMode){
      stopParallelTraining();
      showToast('Training paused for population change');
    }
    curCfg().popSize = Number(e.target.value);
    syncControlsForMode();
    pushConfig();
  });
  ticksSel?.addEventListener('change', (e) => {
    curCfg().evalTicks = Number(e.target.value);
    pushConfig();
  });

  for (let i = 0; i < presetBtns.length; i++) {
    presetBtns[i].addEventListener('click', () => {
      const p = MODE_META[activeMode].presets[i];
      if (!p) return;
      Object.assign(curCfg(), p.vals);
      syncControlsForMode();
      pushConfig();
      showToast(`Applied doctrine: ${p.label}`);
    });
  }

  function switchPilot(mode) {
    if (mode===pilot || mode==='commander') return;
    if (!pilotModes.includes(mode)) throw Error('Unknown category');
    saveToLocalStorage(pilot);
    if (heliActiveInWorld) sim.setHeliNnEnabled(false);
    heliActiveInWorld=false;
    pilot=mode;
    sim.selectPilot(pilotModes.indexOf(mode));
    const fresh=!loaded.has(mode);
    heliCfg=loaded.get(mode) || {...initialPilotConfig};
    loaded.set(mode,heliCfg);
    if(fresh){
      const saved=JSON.parse(localStorage.getItem(checkpoints.key(pilot))||'null');
      if(saved?.cfg) Object.assign(heliCfg,saved.cfg);
      sim.setTrainerConfig(heliCfg);
      if(saved) sim.restoreTrainerSnapshot(heliCfg.hiddenSize,saved);
      if(saved?.examLineup)exams.set(mode,saved.examLineup);
    }
    notifyPilotState();
  }
  document.getElementById('oracle-tab').addEventListener('click',()=>{
    for(const tab of unitTabs){
      tab.classList.remove('active');
      tab.setAttribute('aria-selected','false');
      if(tab.querySelector('small').textContent==='ACTIVE')tab.querySelector('small').textContent='READY';
    }
  });
  const tabList=document.querySelector('.nn-unit-tabs');
  tabList.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const tabs=Array.from(tabList.querySelectorAll('button'));
    const pos=tabs.indexOf(e.target);
    const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:
      (pos+(e.key==='ArrowLeft'?-1:1)+tabs.length)%tabs.length;
    tabs[next].focus();
  });
  document.getElementById('training-map').textContent=MAP_NAME+' · '+NUM_ZONES+' zones · Training varies the seed each generation.';
  for (const tab of unitTabs) {
    tab.title=tab.dataset.label;
    tab.setAttribute('aria-label',tab.dataset.label);
    tab.addEventListener('click', () => {
      const unit=tab.dataset.unit;
      if(oracle.active){
        oracle.activate(false);
        syncControlsForMode();
        updateUi();
      }
      if (unit===activeMode) return;
      if (examRunning) return showToast('Finish the current exam before switching units');
      if(trainingMode) {
        saveToLocalStorage(trainingMode);
        stopParallelTraining();
        showToast('Training paused at the last completed generation');
      }
      switchPilot(unit);
      activeMode=unit;
      syncControlsForMode();
      saveUiState();
      updateUi();
    });
  }

  const setOpen = (open) => {
    drawer.hidden = !open;
    toggleBtn.setAttribute('aria-expanded',String(open));
    try{localStorage.setItem('frontier_lab_open',open?'1':'0');}catch{}
    toggleBtn.classList.toggle('active', open);
    if (open) { oracle.render(); updateUi(); }
  };
  for(const button of document.querySelectorAll('#lab-nav button')){
    button.onclick=()=>{
      const section=document.getElementById(button.dataset.jump);
      if(section.matches('details'))section.open=true;
      section.scrollIntoView({block:'start'});
      section.tabIndex=-1;
      section.focus({preventScroll:true});
    };
  }
  drawer.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.defaultPrevented){
      e.preventDefault();setOpen(false);toggleBtn.focus();
    }
  });
  document.getElementById('oracle-live').onclick=()=>{
    const tab=document.getElementById('oracle-tab');
    tab.click();
    setOpen(true);
    tab.focus();
  };
  toggleBtn.addEventListener('click', () => setOpen(drawer.hidden));
  closeBtn.addEventListener('click', () => {setOpen(false);toggleBtn.focus();});
  expandBtn?.addEventListener('click', () => {
    applyExpanded(!isExpanded);
    saveUiState();
    updateUi();
  });

  btnTrain.addEventListener('click', () => {
    if (trainingMode === activeMode) {
      saveToLocalStorage(activeMode);
      stopParallelTraining();
    } else {
      if(!prepareLineup())return;
      stopParallelTraining();
      trainingMode = activeMode;
      generationsLeft = 0;
      toggleBtn.dataset.progress='Live';
      planStatus.textContent='Continuous training · Stop manually';
      planBar.removeAttribute('value');
      pushConfig();
      recordRun(activeMode,true);
      dispatchParallelGeneration(activeMode);
      showToast(
        activeMode === 'commander'
          ? `Evolving Commander Networks across ${workerCount} CPU cores (Rust WASM)...`
          : `Evolving ${networkNames[pilot]} pilots across ${workerCount} CPU cores (Rust WASM)...`,
      );
    }
    syncControlsForMode();
  });

  planStart.onclick=()=>{
    if(trainingMode){btnTrain.click();return;}
    if(!planCount.reportValidity())return;
    try{startBatch(planCount.valueAsNumber);}
    catch(err){showToast(err.message);}
  };
  function startBatch(count){
    if(trainingMode||examRunning||!prepareLineup())return;
    plan=trainingPlan(count);
    trainingMode = activeMode;
    generationsLeft = count;
    displayPlan('Running');
    try{
      pushConfig();
      recordRun(activeMode,true);
      dispatchParallelGeneration(activeMode);
    }catch(error){
      stopParallelTraining();
      throw error;
    }finally{syncControlsForMode();}
  }
  for(const button of generationButtons){
    button.addEventListener('click',()=>startBatch(Number(button.dataset.generations)));
  }
  function trainingStatus(){
    const st=activeMode==='commander'?sim.readCmdTrainerStatus():sim.readTrainerStatus();
    return {mode:activeMode,running:trainingMode!==null,generation:st.generation,plan:plan?.status()??null,...endPolicy(activeMode,activeExam?.battle),
      remaining:trainingMode?(generationsLeft||'continuous'):0,bestFitness:st.bestFitness,
      examRunning,examSource:activeExam?.source,examMapKm:activeExam?.km,controllers:activeExam?.controllers??(trainingMode?lineup.controllers:undefined),
      testingVersion:selected(activeMode)?.version??null};
  }
  function controlTraining({mode,generations}){
    if(examRunning)return 'An exam is running. Wait for it to finish.';
    if(trainingMode && trainingMode!==mode)return 'Pause '+trainingMode+' training before changing categories.';
    if(generations===0){
      if(trainingMode){
        saveToLocalStorage(trainingMode);
        stopParallelTraining();
        syncControlsForMode();
      }
      return null;
    }
    if(trainingMode)return 'Already training '+trainingMode+'. No second batch started.';
    if(mode!==activeMode){
      if(mode!=='commander' && pilot!==mode && heliActiveInWorld)
        return 'Changing categories would disable the live '+pilot+' pilot. Switch tabs manually first.';
      switchPilot(mode);
      activeMode=mode;
      syncControlsForMode();
      saveUiState();
    }
    setOpen(true);
    startBatch(generations);
    return null;
  }

  btnDeploy.addEventListener('click', () => {
    matchup.clear();
    if (activeMode === 'commander') {
      cmdActiveInWorld = !cmdActiveInWorld;
      if (cmdActiveInWorld) {
        deploy('commander');
        lastCmdSeq = -1;
        dispatchEntries.length = 0;
      } else {
        sim.setCmdNnEnabled(false);
      }
      const gen = selected('commander')?.generation ?? sim.readCmdTrainerStatus().generation;
      showToast(
        cmdActiveInWorld
          ? `Deployed Gen ${gen} Commander Network to Vanguard HQ!`
          : 'Commander Network disabled (Manual / Auto-AI control)',
      );
    } else {
      heliActiveInWorld = !heliActiveInWorld;
      if (heliActiveInWorld) {
        deploy(pilot);
      } else {
        sim.setHeliNnEnabled(false);
      }
      const gen = selected(pilot)?.generation ?? sim.readTrainerStatus().generation;
      showToast(
        heliActiveInWorld
          ? `Deployed Gen ${gen} ${networkNames[pilot]} Neural Net to live battle!`
          : 'Unit pilot disabled',
      );
    }
    syncControlsForMode();
    saveUiState();
    notifyPilotState();
  });

  btnWatch.addEventListener('click', () => {
    matchup.clear();
    if (activeMode === 'commander') {
      sim.cmdTrainerWatchLive(heliActiveInWorld,sim.exports.sim_match_seed()>>>0);
      deploy('commander');
      if(heliActiveInWorld) deploy(pilot);
      cmdActiveInWorld = true;
      lastCmdSeq = -1;
      dispatchEntries.length = 0;
      camera.focus(-40, 0, 290);
      showToast(
        heliActiveInWorld
          ? 'Live 3D Battle: Commander NN + unit NN operating hierarchically vs Crimson AI!'
          : 'Live 3D Battle: Evolved Strategic Commander Network commanding Vanguard vs Crimson AI!',
      );
    } else {
      sim.trainerWatchLive(heliCfg.scenario,sim.exports.sim_match_seed()>>>0);
      deploy(pilot);
      heliActiveInWorld = true;
      cmdActiveInWorld = false;
      if (heliCfg.scenario === 0) {
        camera.focus(-75, 0, 225);
        showToast('Live drill · '+networkNames[pilot]);
      } else {
        camera.focus(-45, 0, 260);
        showToast('Unit pilot deployed on the '+MAP_NAME+' battlefield.');
      }
    }
    syncControlsForMode();
    saveUiState();
    notifyPilotState();
  });

  btnExam.addEventListener('click', () => {
    runParallelExam(activeMode, 5);
  });

  function resetPopulations(){
    if(trainingMode)stopParallelTraining();
    oracle.stop();
    exams.clear();
    restoreMutation(cmdCfg);
    const seed=()=>crypto.getRandomValues(new Uint32Array(1))[0];
    sim.cmdTrainerReset(cmdCfg.hiddenSize,seed());
    sim.setCmdTrainerConfig(cmdCfg);
    // Unopened categories have no in-memory trainer to clear.
    for(const [mode,cfg] of loaded){
      restoreMutation(cfg);
      sim.selectPilot(pilotModes.indexOf(mode));
      sim.trainerReset(cfg.hiddenSize,seed());
      sim.setTrainerConfig(cfg);
    }
    sim.selectPilot(pilotModes.indexOf(pilot));
    if(cmdActiveInWorld)deploy('commander');
    if(heliActiveInWorld)deploy(pilot);
    dispatchEntries.length=0;
    dispatchLogEl.replaceChildren();
    lastCmdSeq=-1;
    planBar.value=0;
    planStatus.textContent='Ready for a new training run.';
    syncControlsForMode();
    updateUi();
    resetState.textContent='Reset complete · 9 populations at Gen 0';
    showToast('All training populations reset to generation 0');
  }
  resetAll.onclick=()=>{
    resetConfirm.returnValue='cancel';
    resetConfirm.showModal();
  };
  resetConfirm.onclose=()=>{
    if(resetConfirm.returnValue!=='reset'||examRunning)return;
    try{checkpoints.reset();}
    catch{showToast('Could not save the reset. Training progress is unchanged.');return;}
    resetPopulations();
  };
  window.addEventListener('storage',e=>{
    if(e.key!==resetKey||!e.newValue||checkpoints.epoch===e.newValue)return;
    checkpoints.sync();
    resetPopulations();
  });

  btnReset.addEventListener('click', () => {
    exams.delete(activeMode);
    restoreMutation(curCfg());
    if (trainingMode === activeMode) {
      stopParallelTraining();
    }
    if (activeMode === 'commander') {
      sim.cmdTrainerReset(cmdCfg.hiddenSize, Date.now() >>> 0);
      sim.setCmdTrainerConfig(cmdCfg);
      localStorage.removeItem(checkpoints.key('commander'));
      dispatchEntries.length = 0;
      showToast('Reset Strategic Commander neural population');
    } else {
      sim.trainerReset(heliCfg.hiddenSize, Date.now() >>> 0);
      sim.setTrainerConfig(heliCfg);
      localStorage.removeItem(checkpoints.key(pilot));
      showToast('Reset unit population');
    }
    if(live(activeMode))deploy(activeMode);
    syncControlsForMode();
    updateUi();
  });

  function downloadJson(payload, filename) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  btnExport.addEventListener('click', () => {
    const n=selected(activeMode);
    if(n){
      const cmd=activeMode==='commander';
      downloadJson({...n,unit:n.mode,
        architecture:cmd?[21,n.hidden,12]:[20,n.hidden,6]},activeMode+'-v'+n.version+'.json');
      return;
    }
    if (activeMode === 'commander') {
      const st = sim.readCmdTrainerStatus();
      const snap = sim.exportCmdTrainerSnapshot();
      downloadJson(
        {
          unit: 'commander',
          architecture: [21, cmdCfg.hiddenSize, 12],
          weightCount: st.weightCount,
          generation: st.generation,
          allTimeBestFitness: Number(st.allTimeBest.toFixed(2)),
          examWinRate: Number(st.examWinRate.toFixed(3)),
          config: cmdCfg,
          ...snap,
        },
        `commander-nn-gen${st.generation}-${st.weightCount}w.json`,
      );
      showToast(`Exported ${st.weightCount}-weight Commander brain (JSON)`);
    } else {
      const st = sim.readTrainerStatus();
      const snap = sim.exportTrainerSnapshot();
      downloadJson(
        {
          unit: pilot==='attack-heli'?'attack_helicopter':pilot,
          architecture: [20, heliCfg.hiddenSize, 6],
          weightCount: st.weightCount,
          generation: st.generation,
          allTimeBestFitness: Number(st.allTimeBest.toFixed(2)),
          examWinRate: Number(st.examWinRate.toFixed(3)),
          config: heliCfg,
          ...snap,
        },
        `${pilot}-nn-gen${st.generation}-${st.weightCount}w.json`,
      );
      showToast(`Exported ${st.weightCount}-weight ${networkNames[pilot]} brain (JSON)`);
    }
  });

  btnImport.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed.weights) || parsed.weights.length < 60) {
        throw new Error('Invalid weight array');
      }
      const isCmd = parsed.unit === 'commander' || [20,21].includes(parsed.architecture?.[0]);
      const h = Number(parsed.architecture?.[1] ?? 12);
      const validH = h;
      parsed.weights=upgradeWeights(isCmd,validH,parsed.weights);
      if(parsed.config)parsed.config.hiddenSize=h;
      if(examRunning || trainingMode) throw Error("Pause training before importing");
      if (isCmd) {
        restoreMutation(cmdCfg);
        cmdCfg.hiddenSize = validH;
        if (parsed.config) Object.assign(cmdCfg, parsed.config);
        activeMode = 'commander';
        sim.setCmdTrainerConfig(cmdCfg);
        sim.restoreCmdTrainerSnapshot(cmdCfg.hiddenSize, parsed);
        saveToLocalStorage('commander');
        saveUiState();
        showToast(`Imported Commander brain (${parsed.weights.length} weights)`);
      } else {
        switchPilot(parsed.mode || (parsed.unit==='attack_helicopter'?'attack-heli':parsed.unit || pilot));
        restoreMutation(heliCfg);
        heliCfg.hiddenSize = validH;
        if (parsed.config) Object.assign(heliCfg, parsed.config);
        activeMode = pilot;
        sim.setTrainerConfig(heliCfg);
        sim.restoreTrainerSnapshot(heliCfg.hiddenSize, parsed);
        saveToLocalStorage(pilot);
        saveUiState();
        showToast(`Imported ${networkNames[pilot]} brain (${parsed.weights.length} weights)`);
      }
      syncControlsForMode();
      updateUi();
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
    if(live(activeMode))deploy(activeMode);
    fileInput.value = '';
  });

  function saveUiState() {
    try {
      localStorage.setItem(
        UI_STORAGE_KEY,
        JSON.stringify({ fullModes:[...fullModes],matchEnd:matchEnd.checked,heliStop:Number(heliEnd.value), choices, pilot, activeMode, cmdActiveInWorld, heliActiveInWorld, isExpanded, workerCount }),
      );
    } catch {}
  }

  function saveToLocalStorage(mode) {
    try {
      if (mode === 'commander') {
        const st = sim.readCmdTrainerStatus();
        const snap = sim.exportCmdTrainerSnapshot();
        localStorage.setItem(
          checkpoints.key('commander'),
          JSON.stringify({
            version: 3,
            hiddenSize: cmdCfg.hiddenSize,
            generation: st.generation,
            cfg: cmdCfg,
            ...snap,
            examLineup:exams.get(mode),
            savedAt: Date.now(),
          }),
        );
      } else {
        const st = sim.readTrainerStatus();
        const snap = sim.exportTrainerSnapshot();
        localStorage.setItem(
          checkpoints.key(pilot),
          JSON.stringify({
            version: 3,
            hiddenSize: heliCfg.hiddenSize,
            generation: st.generation,
            cfg: heliCfg,
            ...snap,
            examLineup:exams.get(mode),
            savedAt: Date.now(),
          }),
        );
      }
    } catch {}
  }

  function flushAllToStorage() {
    saveToLocalStorage('commander');
    saveToLocalStorage(pilot);
    saveUiState();
  }
  window.addEventListener('pagehide', flushAllToStorage);
  window.addEventListener('beforeunload', flushAllToStorage);

  // Restore saved training state
  const restoredNotes = [];
  sim.setCmdTrainerConfig(cmdCfg);
  sim.setTrainerConfig(heliCfg);
  try {
    const rawCmd = localStorage.getItem(checkpoints.key('commander'));
    if (rawCmd) {
      const saved = JSON.parse(rawCmd);
      if(saved.examLineup)exams.set("commander",saved.examLineup);
      if (saved.cfg && typeof saved.cfg === 'object') Object.assign(cmdCfg, saved.cfg);
      if ([8, 12, 16].includes(saved.hiddenSize)) cmdCfg.hiddenSize = saved.hiddenSize;
      sim.setCmdTrainerConfig(cmdCfg);
      if (sim.restoreCmdTrainerSnapshot(cmdCfg.hiddenSize, saved)) {
        const gen = sim.readCmdTrainerStatus().generation;
        if (gen > 0) restoredNotes.push(`CMD Gen ${gen}`);
      }
    }
    const rawHeli = localStorage.getItem(checkpoints.key(pilot));
    if (rawHeli) {
      const saved = JSON.parse(rawHeli);
      if(saved.examLineup)exams.set(pilot,saved.examLineup);
      if (saved.cfg && typeof saved.cfg === 'object') Object.assign(heliCfg, saved.cfg);
      if ([8, 12, 16].includes(saved.hiddenSize)) heliCfg.hiddenSize = saved.hiddenSize;
      sim.setTrainerConfig(heliCfg);
      if (sim.restoreTrainerSnapshot(heliCfg.hiddenSize, saved)) {
        const gen = sim.readTrainerStatus().generation;
        if (gen > 0) restoredNotes.push(`Heli Gen ${gen}`);
      }
    }
    const rawUi = localStorage.getItem(UI_STORAGE_KEY);
    if (rawUi) {
      const ui = JSON.parse(rawUi);
      if(Array.isArray(ui.fullModes))for(const mode of ui.fullModes)if(networkModes.includes(mode))fullModes.add(mode);
      matchEnd.checked=ui.matchEnd!==false;
      if([0,1,2].includes(ui.heliStop))heliEnd.value=String(ui.heliStop);
      if(networkModes.includes(ui.activeMode)) activeMode=ui.activeMode;
      switchPilot(activeMode==='commander' ? ui.pilot || pilot : activeMode);
      if (ui.isExpanded) applyExpanded(true);
      if (typeof ui.workerCount === 'number' && ui.workerCount >= 1) {
        workerCount = Math.min(workerPool.maxHardwareCores, Math.round(ui.workerCount));
        workerPool.resize(workerCount);
        if (workersEl) workersEl.value = String(workerCount);
        if (workersVal) workersVal.textContent = `${workerCount} / ${workerPool.maxHardwareCores} cores`;
      }
      for(const mode of networkModes) choices[mode]=ui.choices?.[mode];
      if (ui.cmdActiveInWorld && !matchup.active) {
        deploy('commander');
        cmdActiveInWorld = true;
      }
      if (ui.heliActiveInWorld) {
        deploy(pilot);
        heliActiveInWorld = true;
      }
    }
  } catch {}

  syncControlsForMode();
  notifyPilotState();
  if (restoredNotes.length > 0) {
    showToast(`Restored saved training: ${restoredNotes.join(' • ')}`);
  }

  // === Visual 1: Fitness Curve + Min–Best Spread Band + Champion Peak ===
  function drawFitnessChart(st, hist) {
    const ctx = fitnessCanvas.getContext('2d');
    const W = fitnessCanvas.width;
    const H = fitnessCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7, 13, 24, 0.88)';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(130, 175, 220, 0.12)';
    ctx.lineWidth = 1;
    for (let y = 1; y < 4; y++) {
      const py = (y / 4) * H;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(W, py);
      ctx.stroke();
    }

    const n = st.historyLen;
    if (n < 1) {
      fitMetaEl.textContent = 'Rust WASM Headless';
      ctx.fillStyle = '#7b93ad';
      ctx.font = '11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Click "Train Evolution" to plot Best / Avg / Min bands', W / 2, H / 2 + 4);
      return;
    }

    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < n; i++) {
      const b = hist[i * 3];
      const a = hist[i * 3 + 1];
      const m = hist[i * 3 + 2];
      minV = Math.min(minV, b, a, m);
      maxV = Math.max(maxV, b, a, m);
    }
    if (st.allTimeBest > maxV && st.generation > 0) maxV = st.allTimeBest;
    const span = Math.max(20, maxV - minV);
    minV -= span * 0.10;
    maxV += span * 0.12;

    const toX = (i) => (n === 1 ? W * 0.5 : 8 + (i / (n - 1)) * (W - 16));
    const toY = (v) => H - 11 - ((v - minV) / (maxV - minV)) * (H - 24);

    // Shaded Min–Best population envelope
    if (n > 1) {
      ctx.fillStyle = activeMode === 'commander' ? 'rgba(245, 158, 11, 0.12)' : 'rgba(56, 189, 248, 0.12)';
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = toX(i);
        const y = toY(hist[i * 3]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = n - 1; i >= 0; i--) {
        ctx.lineTo(toX(i), toY(hist[i * 3 + 2]));
      }
      ctx.closePath();
      ctx.fill();
    }

    // All-time champion peak dashed line
    const champY = toY(st.allTimeBest);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(6, champY);
    ctx.lineTo(W - 6, champY);
    ctx.stroke();
    ctx.restore();

    // Min curve (muted coral)
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = toX(i);
      const y = toY(hist[i * 3 + 2]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Avg curve (amber)
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = toX(i);
      const y = toY(hist[i * 3 + 1]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Best curve (cyan / gold)
    ctx.strokeStyle = activeMode === 'commander' ? '#fbbf24' : '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = toX(i);
      const y = toY(hist[i * 3]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    fitMetaEl.textContent = `Best ${st.bestFitness.toFixed(0)} • Avg ${st.avgFitness.toFixed(0)} • Min ${st.genMinFitness.toFixed(0)}`;
    ctx.font = '9.5px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#6ee7b7';
    ctx.fillText(`Peak ${st.allTimeBest.toFixed(1)}`, 6, 11);
    ctx.textAlign = 'right';
    ctx.fillStyle = activeMode === 'commander' ? '#fbbf24' : '#38bdf8';
    ctx.fillText('Best', W - 74, 11);
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('Avg', W - 40, 11);
    ctx.fillStyle = '#f87171';
    ctx.fillText('Min', W - 6, 11);
  }

  // === Visual 2: Champion 7-Term Reward Attribution Breakdown ===
  function renderRewardAttribution(st) {
    const sliders = MODE_META[activeMode].sliders;
    const comp = st.bestComp || [0, 0, 0, 0, 0, 0, 0];
    const absSum = comp.reduce((acc, v) => acc + Math.abs(v), 0);
    const maxAbs = Math.max(1, ...comp.map((v) => Math.abs(v)));

    if (st.generation < 1 || absSum < 0.01) {
      rewardMetaEl.textContent = 'Run 1+ gen to inspect';
      const empty = document.createElement('div');
      empty.className = 'nn-bar-lbl';
      empty.textContent = 'Train at least 1 generation to see which reward sliders drive Champion fitness.';
      rewardBarsEl.replaceChildren(empty);
      return;
    }

    rewardMetaEl.textContent = `Total ${comp.reduce((a, b) => a + b, 0).toFixed(1)} pts`;
    const rows = sliders.map((s, idx) => {
      const v = comp[idx] || 0;
      const pctShare = Math.round((Math.abs(v) / absSum) * 100);
      const barPct = Math.max(2, Math.round((Math.abs(v) / maxAbs) * 100));

      const row = document.createElement('div');
      row.className = 'nn-bar-row';
      const lbl = document.createElement('span');
      lbl.className = 'nn-bar-lbl';
      lbl.textContent = s.label;
      const track = document.createElement('div');
      track.className = 'nn-bar-track';
      const fill = document.createElement('div');
      fill.className = `nn-bar-fill ${v >= 0 ? 'pos' : 'neg'}`;
      fill.style.width = `${barPct}%`;
      track.append(fill);
      const val = document.createElement('span');
      val.className = 'nn-bar-val';
      val.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(0)} (${pctShare}%)`;
      row.append(lbl, track, val);
      return row;
    });
    rewardBarsEl.replaceChildren(...rows);
  }

  // === Visual 3: Population Fitness Distribution Bar Chart ===
  function drawPopDistribution(st, popArr) {
    const ctx = popCanvas.getContext('2d');
    const W = popCanvas.width;
    const H = popCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7, 13, 24, 0.88)';
    ctx.fillRect(0, 0, W, H);

    const n = Math.min(48, Math.max(0, st.popSize));
    if (st.generation < 1 || n < 2) {
      popMetaEl.textContent = 'Elites • Pool • Culled';
      ctx.fillStyle = '#7b93ad';
      ctx.font = '10.5px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Sorted population fitness appears after Gen 1', W / 2, H / 2 + 4);
      return;
    }

    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < n; i++) {
      if (popArr[i] < minV) minV = popArr[i];
      if (popArr[i] > maxV) maxV = popArr[i];
    }
    const lo = Math.min(0, minV);
    const hi = Math.max(lo + 10, maxV);
    const toY = (v) => H - 10 - ((v - lo) / (hi - lo)) * (H - 22);
    const baseY = toY(Math.max(0, lo));

    const elites = Math.min(Math.floor(n / 2), curCfg().eliteCount);
    const pool = Math.floor(n / 2);
    const padX = 8;
    const barSlot = (W - padX * 2) / n;
    const barW = Math.max(2, barSlot - 2);

    for (let i = 0; i < n; i++) {
      const v = popArr[i];
      const y = toY(v);
      const x = padX + i * barSlot;
      ctx.fillStyle = i < elites ? '#fbbf24' : i < pool ? '#38bdf8' : 'rgba(148, 163, 184, 0.45)';
      ctx.fillRect(x, Math.min(y, baseY), barW, Math.max(2, Math.abs(baseY - y)));
    }

    // Avg reference line
    const avgY = toY(st.avgFitness);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padX, avgY);
    ctx.lineTo(W - padX, avgY);
    ctx.stroke();
    ctx.restore();

    popMetaEl.textContent = `${elites} Elites • σ=${st.fitnessStd.toFixed(1)}`;
    ctx.font = '9px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('Elites', 8, 10);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('Breed 50%', 52, 10);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Culled', 114, 10);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#34d399';
    ctx.fillText(`Avg ${st.avgFitness.toFixed(1)}`, W - 8, 10);
  }

  // === Visual 4: Synaptic Weight Matrix Heatmap + Weight Health + Sensor Importance ===
  function drawWeightAnalytics(isCmd, tele) {
    const ctx = weightCanvas.getContext('2d');
    const W = weightCanvas.width;
    const H = weightCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7, 13, 24, 0.90)';
    ctx.fillRect(0, 0, W, H);

    const inN = isCmd ? 21 : 20;
    const outN = isCmd ? 12 : 6;
    const hSize = selected(activeMode)?.hidden ?? curCfg().hiddenSize;
    const wPtr = isCmd ? sim.exports.cmd_best_weights_ptr() : sim.exports.nn_best_weights_ptr();
    const wLen = selected(activeMode)?.weights.length ?? (isCmd ? sim.exports.cmd_best_weights_len() : sim.exports.nn_best_weights_len());
    const weights = selected(activeMode)?.weights ?? new Float32Array(sim.exports.memory.buffer, wPtr, wLen);

    // Dynamic contrast scaling so early-gen small weights & late-gen large weights both pop clearly
    let sumAbs = 0;
    let maxAbs = 0;
    let nearZero = 0;
    let saturated = 0;
    for (let idx = 0; idx < wLen; idx++) {
      const a = Math.abs(weights[idx]);
      sumAbs += a;
      if (a > maxAbs) maxAbs = a;
      if (a < 0.05) nearZero++;
      if (a > 3.5) saturated++;
    }
    const scaleMax = Math.max(0.45, maxAbs);
    const weightMetaEl = document.getElementById('nn-weight-meta');
    if (weightMetaEl) weightMetaEl.textContent = `-${scaleMax.toFixed(1)} ← 0 → +${scaleMax.toFixed(1)}`;

    const w2Off = inN * hSize + hSize;
    const weightColor = (w) => {
      const c = Math.max(-1, Math.min(1, w / scaleMax));
      if (c >= 0) {
        return `rgb(${Math.round(12 + c * 32)}, ${Math.round(22 + c * 178)}, ${Math.round(36 + c * 214)})`;
      }
      const n = -c;
      return `rgb(${Math.round(28 + n * 224)}, ${Math.round(18 + n * 58)}, ${Math.round(26 + n * 42)})`;
    };

    // Draw W1 (left 62%) and W2 (right 34%)
    const topPad = 15;
    const botPad = 6;
    const plotH = H - topPad - botPad;
    const w1X = 8;
    const w1W = Math.round((W - 28) * 0.62);
    const w2X = w1X + w1W + 12;
    const w2W = W - w2X - 8;

    const cw1 = w1W / inN;
    const ch1 = plotH / hSize;
    for (let j = 0; j < hSize; j++) {
      for (let i = 0; i < inN; i++) {
        ctx.fillStyle = weightColor(weights[j * inN + i]);
        ctx.fillRect(w1X + i * cw1, topPad + j * ch1, Math.max(1, cw1 - 0.8), Math.max(1, ch1 - 0.8));
      }
    }

    const cw2 = w2W / outN;
    const ch2 = plotH / hSize;
    for (let j = 0; j < hSize; j++) {
      for (let k = 0; k < outN; k++) {
        ctx.fillStyle = weightColor(weights[w2Off + k * hSize + j]);
        ctx.fillRect(w2X + k * cw2, topPad + j * ch2, Math.max(1, cw2 - 0.8), Math.max(1, ch2 - 0.8));
      }
    }

    ctx.font = '9px ui-monospace, monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText(`W1 (${inN}×${hSize})`, w1X, 11);
    ctx.fillText(`W2 (${hSize}×${outN})`, w2X, 11);

    const meanAbs = sumAbs / Math.max(1, wLen);
    const zeroPct = Math.round((nearZero / Math.max(1, wLen)) * 100);
    const satPct = Math.round((saturated / Math.max(1, wLen)) * 100);

    // Live hidden neuron tanh saturation if network is currently active
    let hidSatStr = '—';
    if (tele.enabled) {
      let satN = 0;
      for (let j = 0; j < hSize; j++) {
        if (Math.abs(tele.hidden[j]) > 0.92) satN++;
      }
      hidSatStr = `${Math.round((satN / hSize) * 100)}%`;
    }

    const statTiles = [
      ['Mean |W|', meanAbs.toFixed(2)],
      ['Max |W|', maxAbs.toFixed(2)],
      ['Dead <0.05', `${zeroPct}%`],
      ['Sat / Tanh', `${satPct}% / ${hidSatStr}`],
    ].map(([l, v]) => {
      const d = document.createElement('div');
      d.className = 'nn-wstat';
      const s = document.createElement('span');
      s.textContent = l;
      const b = document.createElement('strong');
      b.textContent = v;
      d.append(s, b);
      return d;
    });
    weightStatsEl.replaceChildren(...statTiles);

    // Sensor / Input Feature Importance (top 8 inputs by outgoing L1 norm across W1)
    const inLabels = isCmd ? CMD_INPUT_LABELS : MODE_META[pilot].inLabels;
    const scores = [];
    for (let i = 0; i < inN; i++) {
      let l1 = 0;
      for (let j = 0; j < hSize; j++) {
        l1 += Math.abs(weights[j * inN + i]);
      }
      scores.push({ label: inLabels[i], score: l1 / hSize });
    }
    scores.sort((a, b) => b.score - a.score);
    const top = scores.slice(0, 8);
    const topMax = Math.max(0.1, top[0]?.score || 1);

    const impRows = top.map((item) => {
      const row = document.createElement('div');
      row.className = 'nn-bar-row';
      const lbl = document.createElement('span');
      lbl.className = 'nn-bar-lbl';
      lbl.textContent = item.label;
      const track = document.createElement('div');
      track.className = 'nn-bar-track';
      const fill = document.createElement('div');
      fill.className = 'nn-bar-fill imp';
      fill.style.width = `${Math.max(4, Math.round((item.score / topMax) * 100))}%`;
      track.append(fill);
      const val = document.createElement('span');
      val.className = 'nn-bar-val';
      val.textContent = item.score.toFixed(2);
      row.append(lbl, track, val);
      return row;
    });
    importanceBarsEl.replaceChildren(...impRows);
  }

  // === Visual 5: Automated Training Coach Diagnostics ===
  function updateTrainingCoach(st, hist) {
    if (st.generation < 1) {
      coachBoxEl.className = 'nn-coach-box mono';
      coachBoxEl.textContent = 'Training Coach: Click "Train Evolution" or "+1 Gen" to collect convergence, spread, and reward diagnostics.';
      return;
    }

    const sliders = MODE_META[activeMode].sliders;
    const comp = st.bestComp || [0, 0, 0, 0, 0, 0, 0];
    const absSum = comp.reduce((acc, v) => acc + Math.abs(v), 0);
    let maxIdx = 0;
    for (let i = 1; i < 7; i++) {
      if (Math.abs(comp[i]) > Math.abs(comp[maxIdx])) maxIdx = i;
    }
    const domShare = absSum > 0.01 ? Math.abs(comp[maxIdx]) / absSum : 0;

    // 5-gen average fitness trend
    const n = st.historyLen;
    let delta5 = 0;
    if (n >= 2) {
      const prevIdx = Math.max(0, n - 6);
      delta5 = hist[(n - 1) * 3 + 1] - hist[prevIdx * 3 + 1];
    }

    const cfg = curCfg();
    if (cfg.autoTune !== false && (cfg.tuning || st.stagnationGens >= 6 || (st.generation >= 3 && st.fitnessStd < 3.5))) {
      coachBoxEl.className = 'nn-coach-box mono';
      const state = cfg.tuning;
      const message = state
        ? `Raised mutation ${state.lastChange} at gen ${state.lastGen}. A new champion restores your settings.`
        : 'Mutation settings will be checked when training runs.';
      coachBoxEl.textContent = cfg.mutationSigma >= 0.65 && cfg.mutationRate >= 0.40
        ? 'Automatic mutation limits reached. Holding these settings until a new champion emerges.'
        : message;
    } else if (st.stagnationGens >= 6) {
      coachBoxEl.className = 'nn-coach-box mono warn';
      coachBoxEl.textContent = `⚠ Stagnating (${st.stagnationGens} gens since new champion): Raise Mutation σ to ${(Math.min(0.65, curCfg().mutationSigma + 0.12)).toFixed(2)} or Rate to ${Math.min(40, Math.round(curCfg().mutationRate * 100 + 8))}% to escape local optimum.`;
    } else if (st.generation >= 3 && st.fitnessStd < 3.5) {
      coachBoxEl.className = 'nn-coach-box mono warn';
      coachBoxEl.textContent = `⚠ Low Population Diversity (σ=${st.fitnessStd.toFixed(1)}): Candidates converged too tightly — reduce Elites or raise Mutation Rate.`;
    } else if (st.generation >= 2 && domShare > 0.68) {
      coachBoxEl.className = 'nn-coach-box mono warn';
      coachBoxEl.textContent = `⚠ Reward Imbalance: "${sliders[maxIdx].label}" drives ${Math.round(domShare * 100)}% of Champion fitness — lower it or boost secondary sliders for richer tactics.`;
    } else if (st.examRuns > 0 && st.allTimeBest > 20 && st.examAvgFitness < st.allTimeBest * 0.60) {
      coachBoxEl.className = 'nn-coach-box mono warn';
      coachBoxEl.textContent = `⚠ Overfitting Signal: Exam avg (${st.examAvgFitness.toFixed(1)}) lags Peak (${st.allTimeBest.toFixed(1)}) — increase Eval Duration or train more generations.`;
    } else if (delta5 > 2.0) {
      coachBoxEl.className = 'nn-coach-box mono good';
      coachBoxEl.textContent = `✓ Healthy Evolution: Avg fitness +${delta5.toFixed(1)} over last ${Math.min(5, n - 1)} gens • Spread σ=${st.fitnessStd.toFixed(1)} • Top driver: ${sliders[maxIdx].label} (${Math.round(domShare * 100)}%).`;
    } else {
      coachBoxEl.className = 'nn-coach-box mono';
      coachBoxEl.textContent = `ℹ Exploring: Spread σ=${st.fitnessStd.toFixed(1)} • Top driver: ${sliders[maxIdx].label} (${Math.round(domShare * 100)}%) • Run Exam (5 Seeds) to check unseen generalization.`;
    }
  }

  // === Visual 6: Per-Seed Exam Breakdown Strip ===
  function renderExamSeeds(st, examArr, isCmd) {
    if (st.examRuns < 1) {
      examSeedsEl.hidden = true;
      return;
    }
    examSeedsEl.hidden = false;
    const count = Math.min(5, st.examRuns);
    const chips = [];
    for (let r = 0; r < count; r++) {
      const won = examArr[r * 4] > 0.5;
      const fit = examArr[r * 4 + 1];
      const m1 = examArr[r * 4 + 2];
      const m2 = examArr[r * 4 + 3];
      const chip = document.createElement('div');
      chip.className = `nn-seed-chip ${won ? 'win' : 'loss'}`;
      const top = document.createElement('div');
      top.textContent = `S${r + 1} ${won ? 'WIN' : 'LOSS'}`;
      const sub = document.createElement('small');
      sub.textContent = isCmd
        ? `${fit.toFixed(0)} • ${Math.round(m1)}Z ${m2 >= 0 ? '+' : ''}${Math.round(m2)}`
        : `${fit.toFixed(0)} • ${m1.toFixed(0)}K ${Math.round(m2 * 100)}%`;
      chip.append(top, sub);
      chips.push(chip);
    }
    examSeedsEl.replaceChildren(...chips);
  }

  // === Visual 7: Live Neural Network Activations ===
  function drawLiveNetwork(tele, isCmd) {
    const ctx = netCanvas.getContext('2d');
    const W = netCanvas.width;
    const H = netCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7, 13, 24, 0.85)';
    ctx.fillRect(0, 0, W, H);

    const inN = isCmd ? 21 : 20;
    const outN = isCmd ? 12 : 6;
    const inLabels = isCmd ? CMD_INPUT_LABELS : MODE_META[pilot].inLabels;
    const outLabels = isCmd ? CMD_OUTPUT_LABELS : MODE_META[pilot].outLabels;
    const hSize = selected(activeMode)?.hidden ?? (tele.hiddenSize || curCfg().hiddenSize);

    const xIn = 82;
    const xHid = W * 0.50;
    const xOut = W - 84;

    const inY = (i) => 10 + (i / (inN - 1)) * (H - 20);
    const hidY = (j) => 16 + (j / Math.max(1, hSize - 1)) * (H - 32);
    const outY = (k) => (isCmd ? 14 + (k / (outN - 1)) * (H - 28) : 28 + (k / (outN - 1)) * (H - 56));

    const wPtr = isCmd ? sim.exports.cmd_best_weights_ptr() : sim.exports.nn_best_weights_ptr();
    const wLen = selected(activeMode)?.weights.length ?? (isCmd ? sim.exports.cmd_best_weights_len() : sim.exports.nn_best_weights_len());
    const weights = selected(activeMode)?.weights ?? new Float32Array(sim.exports.memory.buffer, wPtr, wLen);
    const w2Off = inN * hSize + hSize;

    const thresh1 = isCmd ? 0.42 : 0.35;
    for (let j = 0; j < hSize; j++) {
      const y2 = hidY(j);
      for (let i = 0; i < inN; i++) {
        const w = weights[j * inN + i];
        if (Math.abs(w) < thresh1) continue;
        const a = Math.min(0.62, Math.abs(w) * 0.25);
        ctx.strokeStyle = w > 0 ? `rgba(56, 189, 248, ${a})` : `rgba(255, 92, 82, ${a})`;
        ctx.lineWidth = Math.min(1.5, Math.abs(w) * 0.65);
        ctx.beginPath();
        ctx.moveTo(xIn, inY(i));
        ctx.lineTo(xHid, y2);
        ctx.stroke();
      }
    }

    const thresh2 = isCmd ? 0.32 : 0.25;
    for (let k = 0; k < outN; k++) {
      const y2 = outY(k);
      for (let j = 0; j < hSize; j++) {
        const w = weights[w2Off + k * hSize + j];
        if (Math.abs(w) < thresh2) continue;
        const a = Math.min(0.72, Math.abs(w) * 0.30);
        ctx.strokeStyle = w > 0 ? `rgba(52, 211, 153, ${a})` : `rgba(251, 146, 60, ${a})`;
        ctx.lineWidth = Math.min(1.8, Math.abs(w) * 0.78);
        ctx.beginPath();
        ctx.moveTo(xHid, hidY(j));
        ctx.lineTo(xOut, y2);
        ctx.stroke();
      }
    }

    const nodeColor = (val) => {
      const c = Math.max(-1, Math.min(1, val));
      if (c >= 0) return `rgb(${Math.round(30 + c * 30)}, ${Math.round(130 + c * 115)}, ${Math.round(180 + c * 75)})`;
      const n = -c;
      return `rgb(${Math.round(140 + n * 115)}, ${Math.round(70 - n * 25)}, ${Math.round(70 - n * 25)})`;
    };

    ctx.font = isCmd ? '8.8px ui-monospace, monospace' : '9.5px ui-monospace, monospace';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < inN; i++) {
      const y = inY(i);
      const v = tele.enabled ? tele.inputs[i] : 0;
      ctx.fillStyle = nodeColor(v);
      ctx.beginPath();
      ctx.arc(xIn, y, isCmd ? 3.1 : 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9db4cc';
      ctx.textAlign = 'right';
      ctx.fillText(inLabels[i], xIn - 6, y);
    }

    for (let j = 0; j < hSize; j++) {
      const y = hidY(j);
      const v = tele.enabled ? tele.hidden[j] : 0;
      ctx.fillStyle = nodeColor(v);
      ctx.beginPath();
      ctx.arc(xHid, y, 4.1, 0, Math.PI * 2);
      ctx.fill();
    }

    for (let k = 0; k < outN; k++) {
      const y = outY(k);
      const v = tele.enabled ? tele.outputs[k] : 0;
      ctx.fillStyle = nodeColor(v);
      ctx.beginPath();
      ctx.arc(xOut, y, isCmd ? 3.8 : 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e2eef8';
      ctx.textAlign = 'left';
      ctx.fillText(outLabels[k], xOut + 7, y);
    }

    if (isCmd) {
      if (!tele.enabled) {
        intentEl.textContent = 'Use Watch or deploy the commander to inspect live orders.';
      } else {
        const z1 = ZONE_NAMES[tele.primaryZone] || 'BRAVO';
        const z2 = ZONE_NAMES[tele.secondaryZone] || 'ALPHA';
        const aggr = tele.outputs[3];
        const logi = tele.outputs[4] * 0.5 + 0.5;
        const posture = aggr > 0.25 ? 'Aggressive Push' : aggr < -0.25 ? 'Defensive Standoff' : 'Balanced Advance';
        const buyTxt = tele.lastBuyKind >= 0 ? ` • REQ ${UNIT_SHORT[tele.lastBuyKind]}` : '';
        intentEl.textContent = `FOCUS ${z1} → ${z2} • ${posture} • Logi ${Math.round(logi * 100)}%${buyTxt}`;
      }
    } else if (!tele.enabled) {
      intentEl.textContent = 'Use Watch or deploy the selected pilot to inspect it.';
    } else {
      if(pilot!=='attack-heli'){
        intentEl.textContent=networkNames[pilot]+' #'+tele.inspectedUnitId+' · Bravo · '+Math.round(tele.inputs[2]*100)+' m'+(tele.inputs[2]>=1?'+':'');
        return;
      }
      const rangeBias = tele.outputs[2];
      const evade = tele.outputs[3] * 0.5 + 0.5;
      const rearm = tele.outputs[4] * 0.5 + 0.5;
      const armorPref = tele.outputs[5];
      const parts = [];
      if (rearm > 0.58) parts.push('Breaking off to Support Vehicle');
      else parts.push(armorPref >= 0 ? 'Hunting Enemy Armor' : 'Targeting Mobile AA');
      parts.push(rangeBias < -0.15 ? 'Stand-off Kite' : rangeBias > 0.25 ? 'Close Strike' : 'Mid Orbit');
      if (evade > 0.62) parts.push('Evading Mobile AA');
      intentEl.textContent = `Heli #${tele.inspectedUnitId}: ${parts.join(' • ')}`;
    }
  }

  function recordDispatchIfNew(cmdTele) {
    if (!cmdTele.enabled || cmdTele.decisionSeq <= 0 || cmdTele.decisionSeq === lastCmdSeq) return;
    lastCmdSeq = cmdTele.decisionSeq;
    const hud = sim.readHud();
    const mins = Math.floor(hud.matchTime / 60);
    const secs = Math.floor(hud.matchTime % 60);
    const ts = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    const counts=readZoneCounts(sim);
    const assignments=ZONE_NAMES.map((zone,i)=>zone[0]+' '+counts[i]).join(' · ');
    const aggr = cmdTele.outputs[3];
    const posture = aggr > 0.25 ? 'ASSAULT' : aggr < -0.25 ? 'HOLD' : 'ADVANCE';
    const buy = cmdTele.lastBuyKind >= 0 ? ` | BUY ${UNIT_NAMES[cmdTele.lastBuyKind]}` : '';
    const msg = `${posture} · ${assignments} (${cmdTele.spottedEnemies} contacts)${buy}`;
    dispatchEntries.unshift({ ts, msg });
    if (dispatchEntries.length > 8) dispatchEntries.pop();

    const rows = dispatchEntries.map(({ ts: t, msg: m }) => {
      const row = document.createElement('div');
      row.className = 'nn-dispatch-entry';
      const sTime = document.createElement('span');
      sTime.className = 'nn-dispatch-time';
      sTime.textContent = `[${t}]`;
      const sMsg = document.createElement('span');
      sMsg.textContent = m;
      row.append(sTime, sMsg);
      return row;
    });
    dispatchLogEl.replaceChildren(...rows);
  }

  function renderCoreMonitor() {
    const p = (examPool??workerPool).getStats();
    const isBusy = p.busyCount > 0 || trainingMode !== null || examRunning;
    if (coresSummaryEl) {
      const limited=!examRunning && curCfg().popSize<p.targetCount ? ' · Population limits parallel training to '+curCfg().popSize : '';
      if (isBusy) {
        const sp = p.speedup > 1.1 ? ` • ${p.speedup.toFixed(1)}×` : '';
        coresSummaryEl.textContent = `${p.busyCount}/${p.targetCount} active • ${p.evalsPerSec.toFixed(1)} ev/s • ${p.avgMs.toFixed(0)}ms${sp}${limited}`;
      } else {
        coresSummaryEl.textContent = `${p.targetCount} workers ready${limited}`;
      }
    }
    if (coresLedsEl) {
      const leds = p.cores.map((c) => {
        const el = document.createElement('span');
        const modeCls = trainingMode === 'commander' || (examRunning && activeMode === 'commander') ? ' cmd' : '';
        el.className = `nn-core-led${c.busy ? ` busy${modeCls}` : c.ready ? ' ready' : ''}`;
        el.textContent = `W${c.id + 1}`;
        el.title = `Worker ${c.id + 1}: ${c.evals} evals (${c.avgMs ? c.avgMs.toFixed(0) + 'ms avg' : 'ready'})`;
        return el;
      });
      coresLedsEl.replaceChildren(...leds);
    }
    return p;
  }

  function updateUi() {
    const cmdTele = sim.readCmdTelemetry();
    recordDispatchIfNew(cmdTele);

    if (drawer.hidden || oracle.active) return;

    const poolStats = renderCoreMonitor();
    const isCmd = activeMode === 'commander';
    const st = isCmd ? sim.readCmdTrainerStatus() : sim.readTrainerStatus();
    const tele = isCmd ? cmdTele : sim.readNnTelemetry();
    const signals=document.getElementById('nn-senses');
    const views = sim.views();
    if(isCmd){
      const share=tele.enabled?tele.inputs[20]:sim.exports.sim_team_hit_share(0);
      signals.textContent='Blue team hit in last 5 s · '+Math.round(100*share)+'%';
      signals.title='Share of living friendly units damaged in the last five seconds';
    } else {
      let id=tele.enabled?tele.inspectedUnitId:-1;
      if(!tele.enabled){
        const hud=sim.readHud();
        for(let j=0;j<hud.renderUnitTotal;j++){
          const o=j*UNIT_STRIDE_FLOATS;
          if(views.units[o+9]!==0 || views.units[o+8]!==pilotModes.indexOf(pilot))continue;
          const candidate=views.units[o+12];
          if(id<0 || candidate===hud.selectedPrimaryId)id=candidate;
        }
      }
      const count=tele.enabled?Math.round(4*tele.inputs[16]/(1-tele.inputs[16])):sim.exports.sim_direct_count(id);
      const hit=tele.enabled?tele.inputs[17]:sim.exports.sim_recent_hit(id);
      const packed=tele.enabled?0:sim.exports.sim_local_counts(id);
      const decoded=i=>Math.round(4*tele.inputs[i]/(1-tele.inputs[i]));
      const nearby=tele.enabled?decoded(18):packed&65535;
      const ahead=tele.enabled?decoded(19):packed>>>16;
      signals.textContent=id<0?'No active Blue unit of this type':
        '#'+id+' · Allies 100m '+nearby+' · In sight '+count+' · Ahead '+ahead+' · Recent hit '+Math.round(100*hit)+'%';
      signals.title='Other allies within 100 m. Ahead counts directly visible enemies in the forward 180°. Recent hits fade over five seconds.';
    }
    const hist = isCmd ? views.cmdTrainerHistory : views.trainerHistory;
    const popArr = isCmd ? views.cmdTrainerPopFitness : views.trainerPopFitness;
    const examArr = isCmd ? views.cmdTrainerExamDetails : views.trainerExamDetails;

    genBadgeEl.textContent = trainingMode === activeMode && generationsLeft
      ? `GEN ${st.generation} • ${generationsLeft} LEFT`
      : `GEN ${st.generation} • ${st.weightCount} WEIGHTS`;
    const pct = st.popSize > 0 ? (st.evalIndex / st.popSize) * 100 : 0;
    progFillEl.style.width = `${trainingMode === activeMode ? pct : 100}%`;

    // 5-gen average gain
    let delta5Txt = '—';
    if (st.historyLen >= 2) {
      const prevIdx = Math.max(0, st.historyLen - 6);
      const d5 = hist[(st.historyLen - 1) * 3 + 1] - hist[prevIdx * 3 + 1];
      delta5Txt = `${d5 >= 0 ? '+' : ''}${d5.toFixed(1)}`;
    }

    const throughputTxt =
      trainingMode === activeMode || examRunning
        ? `${poolStats.evalsPerSec.toFixed(1)} ev/s`
        : `${poolStats.targetCount} cores`;

    const tileData = isCmd
      ? [
          ['Champion Fit', st.allTimeBest.toFixed(1)],
          ['Zones Held', `${st.bestZones.toFixed(1)} / ${NUM_ZONES}`],
          ['Score Lead', `${st.bestScoreLead >= 0 ? '+' : ''}${Math.round(st.bestScoreLead)}`],
          ['Force Ratio', `${Math.round(st.bestForceRatio * 100)}%`],
          ['Δ5 Gen Avg', delta5Txt],
          ['Pop StdDev', st.fitnessStd.toFixed(1)],
          ['Stagnation', `${st.stagnationGens} gen`],
          ['Throughput', throughputTxt],
        ]
      : [
          ['Champion Fit', st.allTimeBest.toFixed(1)],
          [pilot==='attack-heli'?'Armor Kills':'Arrivals', st.bestKills.toFixed(1)],
          [pilot==='attack-heli'?'Heli Dmg':'Progress %', Math.round(st.bestDamage).toString()],
          ['Survival', `${Math.round(st.bestSurvival * 100)}%`],
          ['Δ5 Gen Avg', delta5Txt],
          ['Pop StdDev', st.fitnessStd.toFixed(1)],
          ['Stagnation', `${st.stagnationGens} gen`],
          ['Throughput', throughputTxt],
        ];

    const tiles = tileData.map(([label, val]) => {
      const d = document.createElement('div');
      d.className = 'nn-metric';
      const l = document.createElement('span');
      l.textContent = label;
      const v = document.createElement('strong');
      v.className = 'mono';
      v.textContent = val;
      d.append(l, v);
      return d;
    });
    metricsEl.replaceChildren(...tiles);

    updateTrainingCoach(st, hist);

    const test=selected(activeMode);
    const last=exams.get(test?.id??activeMode);
    const exam=test ? last : st;
    const km=last?.km??1;
    examDescription.hidden=!(last && exam?.examRuns>0);
    if(!examDescription.hidden && displayedExam!==last){
      displayedExam=last;
      examDescription.firstElementChild.textContent=km+'×'+km+' km · '+last.label;
      examDescription.lastElementChild.textContent=last.detailsText;
    }
    if (exam?.examRuns > 0) {
      examEl.textContent = isCmd
        ? `${title(test)} · EXAM (${exam.examRuns} seeds): Win ${Math.round(exam.examWinRate * 100)}% • Zones ${exam.examAvgZones.toFixed(1)}/${km*2+1} • Lead ${exam.examScoreLead >= 0 ? '+' : ''}${Math.round(exam.examScoreLead)} • Force ${Math.round(exam.examAvgForceRatio * 100)}%`
        : `${title(test)} · EXAM (${exam.examRuns} seeds): Win ${Math.round(exam.examWinRate * 100)}% • Avg Fit ${exam.examAvgFitness.toFixed(1)} • ${pilot==='attack-heli'?'Kills':'Arrivals'} ${exam.examAvgKills.toFixed(2)} • Surv ${Math.round(exam.examAvgSurvival * 100)}%`;
      examEl.classList.add('has-result');
    } else {
      examEl.textContent = 'Run an exam to compare performance across five maps.';
      examEl.classList.remove('has-result');
    }
    renderExamSeeds(exam || {examRuns:0},test ? exam?.details : examArr,isCmd);

    if (isCmd && dispatchEntries.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'nn-dispatch-entry';
      hint.textContent = 'Commander Dispatch Log: activate Commander NN to stream live strategic orders.';
      dispatchLogEl.replaceChildren(hint);
    }

    drawFitnessChart(st, hist);
    renderRewardAttribution(st);
    drawPopDistribution(st, popArr);
    drawWeightAnalytics(isCmd, tele);
    drawLiveNetwork(tele, isCmd);
  }

  return {
    trainingStatus,controlTraining,readReports:reports.read,
    setCommander(side,choice,seat){
      if(choice==='manual'){
        if(cmdActiveInWorld)sim.setCmdNnEnabled(false);
      }else{
        const selected=choice==='champion'
          ? snapshotNetwork(sim,'commander',networkDefaults.commander) : choice;
        matchup.setCommander(side,selected,cmdActiveInWorld && deployed.commander,seat);
      }
      cmdActiveInWorld=false;
      lastCmdSeq=-1;
      dispatchEntries.length=0;
      saveUiState();
      syncControlsForMode();
      notifyPilotState();
    },
    liveController(mode){return live(mode)?deployed[mode]:null;},
    champion(mode){
      if(!loaded.has(mode)){
        const key=checkpoints.key(mode);
        const saved=JSON.parse(localStorage.getItem(key)||'null');
        if(saved?.weights)return {mode,hidden:saved.hiddenSize,generation:saved.generation,
          weights:upgradeWeights(false,saved.hiddenSize,saved.weights)};
      }
      // Read another population without deploying it or changing the active training tab.
      if(mode!==pilot)sim.selectPilot(pilotModes.indexOf(mode));
      try{return snapshotNetwork(sim,mode,'Live champion');}
      finally{if(mode!==pilot)sim.selectPilot(pilotModes.indexOf(pilot));}
    },
    tickFrame(hudTick,hud) {
      oracle.tick(hud);
      // Workers run completely off the main thread so WebGPU stays locked at 60 FPS!
      if ((hudTick & 3) === 0) {
        updateUi();
      }
    },
    busy:()=>!!trainingMode||examRunning||oracle.busy,
    isOpen: () => !drawer.hidden,
    open: () => setOpen(true),
    reapplyLivePilots() {
      if(matchup.active){
        matchup.apply();
      }
      if (cmdActiveInWorld) {
        deploy('commander');
        lastCmdSeq = -1;
        dispatchEntries.length = 0;
      }
      if (heliActiveInWorld) {
        deploy(pilot);
      }
      notifyPilotState();
    },
  };
}
