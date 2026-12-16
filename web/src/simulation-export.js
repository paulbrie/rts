import {MAP_SIZE,HQ_X,ZONE_NAMES} from './battlefield.js';
import {armyValues} from './army-value.js';
import { records } from './unit-roster.js';
import { UNIT_NAMES, ORDER_NAMES, ZONE_STRIDE_FLOATS } from './wasm-bridge.js';

const TEAMS = ['Vanguard', 'Crimson'];
const HZ = 60;
const HISTORY_TICKS = 600 * HZ;
const round = value => Math.round(value * 1000) / 1000;

// Copy before the next WASM call. Unit slots can be reused after a loss,
// so identify a particular unit by both its slot and its spawn tick.
function readSnapshot(sim, hud) {
  const ex = sim.exports;
  const ptr = ex.sim_diagnostics_ptr();
  const count = new Float32Array(ex.memory.buffer, ptr, 1)[0];
  const data = new Float32Array(ex.memory.buffer, ptr, 4 + count * 28);
  const extra = ex.sim_extra_ammo_ptr ? sim.views().extraAmmo : null;
  const readRecord=ex.sim_records_ptr?records(sim):null;
  const units = [];
  for (let o = 4; o < data.length; o += 28) {
    const [id, spawnTick, faction, kind, x, y, z, vx, vz, speedKmh, accelerationMps2,
      order, orderX, orderZ, target, hp, maxHp, ammo, maxAmmo, radius, carrier,
      cargo, sheltered, repair, resupply, selected, limitKmh, yawDeg] =
      Array.from(data.subarray(o, o + 28), round);
    const airborne = kind === 1 || kind === 2;
    const atHQ = Math.hypot(x - (faction ? HQ_X : -HQ_X), z) < 65;
    units.push({
      ...(readRecord?readRecord(ex.sim_record_id(id)):{}),
      assignedZone:ZONE_NAMES[ex.sim_unit_zone(id)]??null,
      ...(sim.matchup?.[0]?.partners?.length?{commander:1+ex.sim_unit_commander(id)}:{}),
      id, spawnTick, team: TEAMS[faction], type: UNIT_NAMES[kind], airborne,
      x, y, z, vx, vz, speedKmh, limitKmh, accelerationMps2, yawDeg, radius,
      order: ORDER_NAMES[order], orderX: order ? orderX : null, orderZ: order ? orderZ : null,
      targetId: target < 0 ? null : target, hp, maxHp, ammo, maxAmmo,
      ...(extra && kind <= 1 ? {pulseAmmo:round(extra[id*2]),maxPulseAmmo:sim.preset.data[kind].pulseAmmo} : {}),
      ...(extra && kind === 1 ? {echoAmmo:round(extra[id*2+1]),maxEchoAmmo:sim.preset.data[kind].echoAmmo,
        missiles:Math.floor(extra[id*2+1]),maxMissiles:sim.preset.data[kind].echoAmmo} : {}),
      carrierId: carrier < 0 ? null : carrier, cargo, sheltered: !!sheltered,
      atHQ, repairing: repair > 0, resupplying: resupply > 0, selected: !!selected,
      nearbyIds: [],
    });
  }
  // Use the same horizontal spacing threshold as the simulation. A nearby
  // pair indicates crowding, not necessarily a physical collision.
  for (let i = 0; i < units.length; i++) {
    const a = units[i];
    if (a.carrierId !== null) continue;
    for (let j = i + 1; j < units.length; j++) {
      const b = units[j];
      if (b.carrierId !== null || a.airborne !== b.airborne) continue;
      if (Math.hypot(a.x - b.x, a.z - b.z) < a.radius + b.radius + 3) {
        a.nearbyIds.push(b.id);
        b.nearbyIds.push(a.id);
      }
    }
  }
  const z = sim.views().zones;
  const zones = ZONE_NAMES.map((name, index) => {
    const o = index * ZONE_STRIDE_FLOATS;
    return { name, x: z[o], z: z[o+2], radius: z[o+3], owner: TEAMS[z[o+4]] ?? null,
      progress: round(z[o+5]), contested: !!z[o+6] };
  });
  return {
    tick: hud.tickCount, seconds: round(hud.tickCount / HZ),
    score: [hud.scoreBlue, hud.scoreRed], commandPoints: [round(hud.reqBlue), round(hud.reqRed)],
    winner: TEAMS[hud.winner] ?? null, paused: hud.paused, timeScale: hud.simSpeed,
    autoAI: hud.aiBlueEnabled, fog: !!data[3],
    ...(sim.matchup ? {controllers:{blue:sim.matchup[0],red:sim.matchup[1]}} :
      {commanderNN: !!data[1], helicopterNN: !!data[2]}),
    zones, units, armyValue:armyValues(units,sim.preset.data),
  };
}

export function createSimulationLog(sim,onSample) {
  let samples = [];
  let seed;
  let lastTick = -1;
  function record(hud, force = false) {
    const tick = hud.tickCount;
    const currentSeed = sim.exports.sim_match_seed()>>>0;
    if (seed !== currentSeed || tick < lastTick) {
      samples = [];
      seed = currentSeed;
      lastTick = -1;
    }
    if (!force && Math.floor(tick / HZ) === Math.floor(lastTick / HZ)
        && (tick===lastTick || (!hud.paused && hud.winner<0))) return;
    const snapshot = readSnapshot(sim, hud);
    if (tick === lastTick) samples.pop();
    samples.push(snapshot);
    onSample?.(seed,snapshot);
    lastTick = tick;
    while (samples[0].tick < tick - HISTORY_TICKS) samples.shift();
  }

  function exportData() {
    record(sim.readHud(), true);
    const { data, count } = sim.readObstacles();
    const stages=sim.views().buildingStages;
    const obstacles = Array.from({length: count}, (_, i) => {
      const [x, y, z, radius, height, kind] = Array.from(data.subarray(i*8, i*8+6), round);
      return { x, y, z, radius, height, ...(kind===4?{damageStage:stages[i]}:{}), type: ['tree','rock','HQ','hangar','house'][kind] };
    });
    const getRecord=sim.exports.sim_records_len?records(sim):null;
    const interceptions=[], events=sim.views().interceptions;
    for(let i=0;events && i<events.length;i+=6){
      if(events[i]<samples[0].tick)continue;
      const source=getRecord(events[i+4]),other=getRecord(events[i+5]);
      interceptions.push({tick:events[i],sourceId:source.id,sourceSpawnTick:source.spawnTick,
        interceptorId:other.id,interceptorSpawnTick:other.spawnTick});
    }
    return {
      interceptions,
      unitStats:getRecord?Array.from({length:sim.exports.sim_records_len()},(_,i)=>getRecord(i)):[],
      forests: Array.from({length:sim.views().forests.length/3},(_,i)=>{
        const [x,z,radius]=sim.views().forests.subarray(i*3,i*3+3);
        return {x,z,radius,armorMultiplier:2};
      }),
      format: 'frontier-command-v1', preset: sim.preset, exportedAt: new Date().toISOString(), seed,
      ticksPerSecond: HZ, teamOrder: TEAMS, mapSizeMetres: MAP_SIZE,
      notes: [
        'All living units including those hidden by fog. Track a unit by id and spawnTick.',
        'Coordinates are metres from map centre. Y is elevation. Velocity is in metres per second.',
        'Order coordinates are stored destinations, not intermediate steering waypoints.',
        'nearbyIds lists units inside the separation distance in the same air or ground group.',
      ],
      obstacles, samples: samples.slice(),
    };
  }

  function download() {
    const payload = exportData();
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `frontier-${seed}-tick-${lastTick}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return payload.samples.length;
  }
  record(sim.readHud());
  function inspect(unitId){
    record(sim.readHud());
    if(unitId===undefined)return {source:'match',seed,tick:lastTick,
      units:samples.at(-1).units.map(({id,spawnTick,team,type})=>({id,spawnTick,team,type}))};
    const rows=[];
    for(const {tick,units} of samples.slice(-60)){
      const u=units.find(unit=>unit.id===unitId);
      if(!u)continue;
      const {spawnTick,type,order,x,y,z,hp,ammo,pulseAmmo,echoAmmo,repairing,resupplying,atHQ}=u;
      rows.push({tick,spawnTick,type,order,x,y,z,hp,ammo,pulseAmmo,echoAmmo,repairing,resupplying,atHQ});
    }
    return {source:'match',seed,unitId,ticksPerSecond:HZ,rows};
  }
  return { record, exportData, download, inspect };
}
