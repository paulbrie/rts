// Order matches Rust UnitKind.
export const pilotModes = ['tank','attack-heli','transport','infantry','support','anti-air','artillery','stryker'];
export const networkModes = ['commander',...pilotModes];
export const networkNames = {commander:'Commander','attack-heli':'Attack Helicopter',
  tank:'Tank',transport:'Transport Helicopter',infantry:'Infantry',support:'Support Vehicle',
  'anti-air':'Mobile AA',artillery:'Artillery',stryker:'Stryker APC'};

// Stable defaults for unnamed saves and unsaved training populations.
export const networkDefaults = {
  commander:'Atlas', tank:'Bison', 'attack-heli':'Kestrel', transport:'Heron',
  infantry:'Lynx', support:'Beacon', 'anti-air':'Argus', artillery:'Echo', stryker:'Rover'
};

export function networkLabel(n,mode=n.mode){
  const name=n.name?.trim() || networkDefaults[mode] || networkNames[mode];
  return name+(n.version?' v'+n.version:' G'+n.generation);
}

// W1 is row-major by hidden neuron. Append neutral inputs to each row,
// keeping all original biases, W2 and output biases in order.
export function upgradeWeights(commander,hidden,weights) {
  const [inputs,outputs]=commander?[21,12]:[20,6];
  const count=n=>hidden*(n+1+outputs)+outputs;
  if(![8,12,16].includes(hidden) || !weights.every(x=>Number.isFinite(x)&&Number.isFinite(Math.fround(x))))
    throw Error('Invalid network weights');
  if(weights.length===count(inputs))return weights;
  const oldInputs=(commander?[20]:[16,18]).find(n=>weights.length===count(n));
  if(!oldInputs)throw Error('Unexpected network dimensions');
  const expanded=Array(count(inputs)).fill(0);
  for(let j=0;j<hidden;j++)
    for(let i=0;i<oldInputs;i++)expanded[j*inputs+i]=weights[j*oldInputs+i];
  for(let i=hidden*oldInputs;i<weights.length;i++)expanded[i+hidden*(inputs-oldInputs)]=weights[i];
  return expanded;
}

export function upgradeNetwork(n){
  const weights=upgradeWeights(n.mode==='commander',n.hidden,n.weights);
  return weights===n.weights?n:{...n,weights};
}

export function validateNetwork({mode,hidden,weights,generation}) {
  const count = mode==='commander' ? hidden*34+12 : hidden*27+6;
  if (!networkModes.includes(mode) || ![8,12,16].includes(hidden) ||
      !Number.isSafeInteger(generation) || generation<0 ||
      !Array.isArray(weights) || weights.length!==count ||
      !weights.every(x=>Number.isFinite(x) && Number.isFinite(Math.fround(x))))
    throw Error('Invalid network type, topology or weights');
}

export async function networks(snapshot) {
  const res=await fetch('./api/networks',snapshot ? {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(snapshot)
  } : {cache:'no-store'});
  if(!res.ok) throw Error('Could not '+(snapshot?'save':'load')+' network versions');
  const data=await res.json();
  return snapshot?upgradeNetwork(data):data.map(upgradeNetwork);
}

export function snapshotNetwork(sim,mode,name) {
  const st=mode==='commander'?sim.readCmdTrainerStatus():sim.readTrainerStatus();
  const weights=Array.from(sim.copyBestWeightsForExam(mode));
  const hidden=mode==='commander'?(weights.length-12)/34:(weights.length-6)/27;
  const snapshot={mode,name:name.trim(),hidden,weights,generation:st.generation,revision:sim.preset.id};
  validateNetwork(snapshot);
  return snapshot;
}

export function deployNetwork(sim,mode,version) {
  if(!version) {
    if(mode==='commander')sim.cmdTrainerDeployBest();
    else sim.trainerDeployBest();
    return;
  }
  version=upgradeNetwork(version);
  validateNetwork(version);
  if(version.mode!==mode)throw Error('Wrong network type');
  const ex=sim.exports;
  const ptr=ex.sim_live_network_ptr(mode==='commander'?1:0,version.hidden);
  new Float32Array(ex.memory.buffer,ptr,version.weights.length).set(version.weights);
}

// Worker rows start with fitness. The four-column chart starts with won.
export function summarizeExam(mode,results){
  const cmd=mode==='commander';
  const won=cmd?5:6;
  const avg=i=>results.reduce((sum,r)=>sum+r[i],0)/results.length;
  return {examRuns:results.length,examWinRate:avg(won),examAvgFitness:avg(0),
    examAvgKills:avg(1),examAvgZones:avg(1),examAvgSurvival:avg(3),
    examScoreLead:avg(cmd?2:5),examAvgForceRatio:avg(3),
    details:results.flatMap(r=>[r[won],r[0],r[1],r[cmd?2:3]])};
}
