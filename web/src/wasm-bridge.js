import {NUM_ZONES, MAP_KM, WASM_URL} from './battlefield.js';
import {upgradeWeights} from './network-library.js';
import {configure,defaults,upgradeMissileSettings} from './settings-schema.js';
// Zero-copy bridge to Rust WASM simulation & Attack Helicopter Neural Trainer linear memory.

export const MAX_UNITS = 256;
export const MAX_PROJECTILES = 768;
export const MAX_PARTICLES = 2048;
export const MAX_BEAMS = 128;
export {NUM_ZONES};
export const MAX_HISTORY = 256;

export const UNIT_STRIDE_FLOATS = 16; // 64 bytes per RenderUnit
export const PROJ_STRIDE_FLOATS = 8;  // 32 bytes per RenderProjectile
export const PARTICLE_STRIDE_FLOATS = 8;
export const BEAM_STRIDE_FLOATS = 8;
export const ZONE_STRIDE_FLOATS = 8;

export const UNIT_NAMES = [
  'Main Battle Tank',
  'Attack Helicopter',
  'Transport Helicopter',
  'Infantry Squad',
  'Support Vehicle',
  'Mobile AA (SAM/C-RAM)',
  '155mm Artillery',
  'Stryker APC',
];

export const UNIT_COSTS = [160, 190, 120, 75, 110, 155, 180, 95];
export const UNIT_MAX_SPEEDS_KMH = [72, 158, 187, 4, 45, 72, 54, 90];

export const ORDER_NAMES = [
  'Hold Position',
  'Moving',
  'Attack-Move',
  'Engaging Target',
  'Boarding Transport',
  'Airlift Pickup',
  'Deploying Cargo',
  'Resupplying',
  'Leaving Battle',
  'Following',
];

export const SFX = {
  CANNON: 1 << 0,
  ROCKET: 1 << 1,
  RIFLE: 1 << 2,
  EXPLOSION: 1 << 3,
  REPAIR: 1 << 4,
  CAPTURE: 1 << 5,
  AIRLIFT: 1 << 6,
  VICTORY: 1 << 7,
  REFUND: 1 << 8,
};

export async function loadSimWasm(url = WASM_URL, preset, seed=Date.now()>>>0) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  const bytes = await response.arrayBuffer();
  const wasmModule = await WebAssembly.compile(bytes);
  const instance = await WebAssembly.instantiate(wasmModule, {});
  const ex = instance.exports;

  if((ex.sim_map_km?.()??1)!==MAP_KM)throw Error('Map and simulation size mismatch. Rebuild with ./build.sh');
  preset ??= {id:1,name:'Default',version:1,data:defaults(ex)};
  // A running local server may still serve pre-missile presets until restarted.
  configure(ex,upgradeMissileSettings(preset.data));
  [...preset.data.slice(0,7),preset.data[8]].forEach((row,i)=>{
    UNIT_COSTS[i] = row.cost;
    UNIT_MAX_SPEEDS_KMH[i] = Math.round(row.speed * 3.6);
  });
  ex.sim_init(seed >>> 0);

  const hudPtr = ex.sim_hud_ptr();
  const hudLen = ex.sim_hud_len();
  const extraAmmoPtr = ex.sim_extra_ammo_ptr();
  const unitsPtr = ex.sim_render_units_ptr();
  const projPtr = ex.sim_render_projectiles_ptr();
  const particlesPtr = ex.sim_render_particles_ptr();
  const beamsPtr = ex.sim_render_beams_ptr();
  const zonesPtr = ex.sim_render_zones_ptr();
  const unitSpeedsPtr = ex.sim_unit_speeds_ptr();
  const unitAccelsPtr = ex.sim_unit_accels_ptr();

  const nnTelePtr = ex.nn_telemetry_ptr();
  const nnTeleLen = ex.nn_telemetry_len();
  let trStatusPtr = ex.trainer_status_ptr();
  const trStatusLen = ex.trainer_status_len();
  let trHistPtr = ex.trainer_history_ptr();
  let trPopPtr = ex.trainer_pop_fitness_ptr();
  let trExamPtr = ex.trainer_exam_details_ptr();
  const cmdTelePtr = ex.cmd_telemetry_ptr();
  const cmdTeleLen = ex.cmd_telemetry_len();
  const cmdTrStatusPtr = ex.cmd_trainer_status_ptr();
  const cmdTrStatusLen = ex.cmd_trainer_status_len();
  const cmdTrHistPtr = ex.cmd_trainer_history_ptr();
  const cmdTrPopPtr = ex.cmd_trainer_pop_fitness_ptr();
  const cmdTrExamPtr = ex.cmd_trainer_exam_details_ptr();
  const fogPtr = ex.sim_fog_ptr();
  const fogGrid = ex.sim_fog_grid();

  let cachedBuffer = null;
  let views = null;

  function ensureViews() {
    const buf = ex.memory.buffer;
    if (buf !== cachedBuffer) {
      cachedBuffer = buf;
      views = {
        hud: new Float32Array(buf, hudPtr, hudLen),
        forests: new Float32Array(buf, ex.sim_forests_ptr(), ex.sim_forests_len()*3),
        extraAmmo: new Float32Array(buf, extraAmmoPtr, MAX_UNITS * 2),
        units: new Float32Array(buf, unitsPtr, MAX_UNITS * UNIT_STRIDE_FLOATS),
        projectiles: new Float32Array(buf, projPtr, MAX_PROJECTILES * PROJ_STRIDE_FLOATS),
        particles: new Float32Array(buf, particlesPtr, MAX_PARTICLES * PARTICLE_STRIDE_FLOATS),
        beams: new Float32Array(buf, beamsPtr, MAX_BEAMS * BEAM_STRIDE_FLOATS),
        zones: new Float32Array(buf, zonesPtr, NUM_ZONES * ZONE_STRIDE_FLOATS),
        unitHp: new Float32Array(buf,ex.sim_roster_hp_ptr(),MAX_UNITS),
        unitAmmo: new Float32Array(buf,ex.sim_roster_ammo_ptr(),MAX_UNITS),
        unitSpeeds: new Float32Array(buf, unitSpeedsPtr, MAX_UNITS),
        unitAccels: new Float32Array(buf, unitAccelsPtr, MAX_UNITS),
        nnTelemetry: new Float32Array(buf, nnTelePtr, nnTeleLen),
        trainerStatus: new Float32Array(buf, trStatusPtr, trStatusLen),
        trainerHistory: new Float32Array(buf, trHistPtr, MAX_HISTORY * 3),
        trainerPopFitness: new Float32Array(buf, trPopPtr, 48),
        trainerExamDetails: new Float32Array(buf, trExamPtr, 40),
        cmdTelemetry: new Float32Array(buf, cmdTelePtr, cmdTeleLen),
        cmdTrainerStatus: new Float32Array(buf, cmdTrStatusPtr, cmdTrStatusLen),
        cmdTrainerHistory: new Float32Array(buf, cmdTrHistPtr, MAX_HISTORY * 3),
        cmdTrainerPopFitness: new Float32Array(buf, cmdTrPopPtr, 48),
        cmdTrainerExamDetails: new Float32Array(buf, cmdTrExamPtr, 40),
        fog: new Uint8Array(buf, fogPtr, fogGrid * fogGrid),
      };
    }
    return views;
  }

  return {
    preset,
    exports: ex,
    wasmModule,
    selectPilot(kind) {
      ex.select_pilot(kind);
      trStatusPtr = ex.trainer_status_ptr();
      trHistPtr = ex.trainer_history_ptr();
      trPopPtr = ex.trainer_pop_fitness_ptr();
      trExamPtr = ex.trainer_exam_details_ptr();
      cachedBuffer = null;
      ensureViews();
    },
    init(seed = Date.now() >>> 0) {
      ex.sim_init(seed >>> 0);
      return ensureViews();
    },
    step(n = 1) {
      ex.sim_step(n);
      return ensureViews();
    },
    clearSfx() {
      ex.sim_clear_sfx();
    },
    terrainHeight(x, z) {
      return ex.sim_terrain_height(x, z);
    },
    views() {
      const view = ensureViews();
      // These vectors can grow or move independently of the WASM memory buffer.
      view.routes = new Float32Array(ex.memory.buffer,ex.sim_routes_ptr(),ex.sim_routes_len());
      view.impacts = new Float32Array(ex.memory.buffer,ex.sim_visible_impacts_ptr(),ex.sim_visible_impacts_len()*5);
      view.buildingStages = new Uint8Array(ex.memory.buffer,ex.sim_building_stages_ptr(),ex.sim_obstacles_len());
      view.interceptions = new Float32Array(ex.memory.buffer,ex.sim_interceptions_ptr(),ex.sim_interceptions_len()*6);
      view.craters = new Float32Array(ex.memory.buffer,ex.sim_craters_ptr(),ex.sim_craters_len()*4);
      view.wrecks = new Float32Array(ex.memory.buffer,ex.sim_wrecks_ptr(),ex.sim_wrecks_len()*UNIT_STRIDE_FLOATS);
      return view;
    },
    clearSelection: () => ex.sim_clear_selection(),
    selectUnit: (id, add = false) => ex.sim_select_unit(id, add ? 1 : 0),
    selectAllOfKind: (kind) => ex.sim_select_all_of_kind(kind),
    orderMove: (x, z, attackMove = false, append = false) => ex.sim_order_move(x, z, attackMove ? 1 : 0, append ? 1 : 0),
    orderFollow: id => ex.sim_order_follow(id),
    orderAttackUnit: (targetId) => ex.sim_order_attack_unit(targetId),
    orderInteractFriendly: (targetId) => ex.sim_order_interact_friendly(targetId),
    orderUnload: (usePos = false, x = 0, z = 0) => ex.sim_order_unload(usePos ? 1 : 0, x, z),
    orderLoadNearest: () => ex.sim_order_load_nearest(),
    orderStop: () => ex.sim_order_stop(),
    infantryRide(){
      const ride=ex.sim_infantry_ride();
      const vehicle=ride<0?-ride-1:null;
      return {
        carrier:ride>=0?ride:null, vehicle,
        cost:UNIT_COSTS[3]+(vehicle===null?0:UNIT_COSTS[vehicle]),
        slots:vehicle===null?1:2,
      };
    },
    produce: (kind) => ex.sim_produce(kind),
    setPaused: (p) => ex.sim_set_paused(p ? 1 : 0),
    setSpeed: (s) => ex.sim_set_speed(s),
    setAiBlue: (e) => ex.sim_set_ai_blue(e ? 1 : 0),
    setFogEnabled: (e) => ex.sim_set_fog_enabled(e ? 1 : 0),
    fogGrid,
    readObstacles() {
      const len = ex.sim_obstacles_len();
      const ptr = ex.sim_obstacles_ptr();
      return {
        count: len,
        data: new Float32Array(ex.memory.buffer, ptr, len * 8),
        lanes: new Float32Array(ex.memory.buffer,ex.sim_lanes_ptr(),ex.sim_lanes_len()*4),
      };
    },

    // === Attack Helicopter Neural Network & Evolutionary Lab API ===
    setHeliNnEnabled: (enabled) => ex.nn_set_heli_enabled(enabled ? 1 : 0),
    setTrainerConfig(cfg) {
      ex.trainer_set_config(
        cfg.scenario,
        cfg.popSize,
        cfg.hiddenSize,
        cfg.eliteCount,
        cfg.evalTicks,
        cfg.mutationRate,
        cfg.mutationSigma,
        cfg.wArmorKill,
        cfg.wDamage,
        cfg.wSurvival,
        cfg.wResupply,
        cfg.wZoneScore,
        cfg.wStandoff,
        cfg.wCapture ?? 0,
      );
    },
    trainerReset(hiddenSize, seed = Date.now() >>> 0) {
      ex.trainer_reset(hiddenSize, seed >>> 0);
    },
    trainerStepBatch(batch = 3) {
      return ex.trainer_step_batch(batch) !== 0;
    },
    trainerRunExam(runs = 5) {
      ex.trainer_run_exam(runs);
    },
    trainerDeployBest() {
      ex.trainer_deploy_best_to_world();
    },
    trainerWatchLive(scenario, seed = Date.now() >>> 0) {
      ex.trainer_watch_live(scenario, seed >>> 0);
    },
    exportBestWeights() {
      const ptr = ex.nn_best_weights_ptr();
      const len = ex.nn_best_weights_len();
      const view = new Float32Array(ex.memory.buffer, ptr, len);
      return Array.from(view, (v) => Number(v.toFixed(5)));
    },
    importBestWeights(hiddenSize, weightsArray) {
      weightsArray=upgradeWeights(false,hiddenSize,weightsArray);
      const ptr = ex.nn_best_weights_ptr();
      const view = new Float32Array(ex.memory.buffer, ptr, weightsArray.length);
      for (let i = 0; i < view.length; i++) {
        view[i] = Number(weightsArray[i]) || 0;
      }
      ex.nn_apply_imported_weights(hiddenSize);
    },
    exportTrainerSnapshot() {
      const v = ensureViews();
      const historyLen = Math.max(0, Math.min(MAX_HISTORY, Math.round(v.trainerStatus[11] || 0)));
      const popSize = Math.max(0, Math.min(48, Math.round(v.trainerStatus[2] || 24)));
      const examRuns = Math.max(0, Math.min(10, Math.round(v.trainerStatus[17] || 0)));
      const ptr = ex.nn_best_weights_ptr();
      const len = ex.nn_best_weights_len();
      const wView = new Float32Array(ex.memory.buffer, ptr, len);
      return {
        weights: Array.from(wView, (x) => Number(x.toFixed(5))),
        status: Array.from(v.trainerStatus, (x) => (Number.isFinite(x) ? Number(x.toFixed(4)) : 0)),
        history: Array.from(v.trainerHistory.subarray(0, historyLen * 3), (x) => Number(x.toFixed(3))),
        historyStride: 3,
        popFitness: Array.from(v.trainerPopFitness.subarray(0, popSize), (x) => Number(x.toFixed(2))),
        examDetails: Array.from(v.trainerExamDetails.subarray(0, examRuns * 4), (x) => Number(x.toFixed(3))),
        historyLen,
      };
    },
    restoreTrainerSnapshot(hiddenSize, snap) {
      if (!snap || !Array.isArray(snap.weights) || snap.weights.length < 60) return false;
      snap={...snap,weights:upgradeWeights(false,hiddenSize,snap.weights)};
      const ptr = ex.nn_best_weights_ptr();
      const wView = new Float32Array(ex.memory.buffer, ptr, snap.weights.length);
      for (let i = 0; i < wView.length; i++) wView[i] = Number(snap.weights[i]) || 0;
      ex.nn_apply_imported_weights(hiddenSize);

      const v = ensureViews();
      v.trainerStatus[27]=0;
      if (Array.isArray(snap.status)) {
        const n = Math.min(v.trainerStatus.length, snap.status.length);
        for (let i = 0; i < n; i++) v.trainerStatus[i] = Number(snap.status[i]) || 0;
      } else if (typeof snap.generation === 'number') {
        v.trainerStatus[0] = snap.generation;
      }
      let historyLen = 0;
      if (Array.isArray(snap.history)) {
        const stride = snap.historyStride === 3 ? 3 : 2;
        historyLen = Math.min(MAX_HISTORY, Math.floor(snap.history.length / stride));
        for (let i = 0; i < historyLen; i++) {
          v.trainerHistory[i * 3] = Number(snap.history[i * stride]) || 0;
          v.trainerHistory[i * 3 + 1] = Number(snap.history[i * stride + 1]) || 0;
          v.trainerHistory[i * 3 + 2] = stride === 3 ? (Number(snap.history[i * 3 + 2]) || 0) : v.trainerHistory[i * 3 + 1];
        }
      }
      if (Array.isArray(snap.popFitness)) {
        const n = Math.min(48, snap.popFitness.length);
        for (let i = 0; i < n; i++) v.trainerPopFitness[i] = Number(snap.popFitness[i]) || 0;
      }
      if (Array.isArray(snap.examDetails)) {
        const n = Math.min(40, snap.examDetails.length);
        for (let i = 0; i < n; i++) v.trainerExamDetails[i] = Number(snap.examDetails[i]) || 0;
      }
      ex.nn_finalize_restore(historyLen);
      return true;
    },

    // === Armata-style Strategic Commander Neural Network & Evolutionary Lab API ===
    setCmdNnEnabled: (enabled) => ex.cmd_set_enabled(enabled ? 1 : 0),
    setCmdTrainerConfig(cfg) {
      ex.cmd_trainer_set_config(
        cfg.scenario,
        cfg.popSize,
        cfg.hiddenSize,
        cfg.eliteCount,
        cfg.evalTicks,
        cfg.mutationRate,
        cfg.mutationSigma,
        cfg.wZoneControl,
        cfg.wScoreLead,
        cfg.wAttrition,
        cfg.wSurvival,
        cfg.wEconomy,
        cfg.wWinBonus,
        cfg.wCapture ?? 0,
      );
    },
    cmdTrainerReset(hiddenSize, seed = Date.now() >>> 0) {
      ex.cmd_trainer_reset(hiddenSize, seed >>> 0);
    },
    cmdTrainerStepBatch(batch = 1) {
      return ex.cmd_trainer_step_batch(batch) !== 0;
    },
    cmdTrainerRunExam(runs = 5) {
      ex.cmd_trainer_run_exam(runs);
    },
    cmdTrainerDeployBest() {
      ex.cmd_trainer_deploy_best_to_world();
    },
    cmdTrainerWatchLive(keepHeliNn = false, seed = Date.now() >>> 0) {
      ex.cmd_trainer_watch_live(keepHeliNn ? 1 : 0, seed >>> 0);
    },
    exportCmdBestWeights() {
      const ptr = ex.cmd_best_weights_ptr();
      const len = ex.cmd_best_weights_len();
      const view = new Float32Array(ex.memory.buffer, ptr, len);
      return Array.from(view, (v) => Number(v.toFixed(5)));
    },
    importCmdBestWeights(hiddenSize, weightsArray) {
      weightsArray=upgradeWeights(true,hiddenSize,weightsArray);
      const ptr = ex.cmd_best_weights_ptr();
      const view = new Float32Array(ex.memory.buffer, ptr, weightsArray.length);
      for (let i = 0; i < view.length; i++) {
        view[i] = Number(weightsArray[i]) || 0;
      }
      ex.cmd_apply_imported_weights(hiddenSize);
    },
    exportCmdTrainerSnapshot() {
      const v = ensureViews();
      const historyLen = Math.max(0, Math.min(MAX_HISTORY, Math.round(v.cmdTrainerStatus[11] || 0)));
      const popSize = Math.max(0, Math.min(48, Math.round(v.cmdTrainerStatus[2] || 20)));
      const examRuns = Math.max(0, Math.min(10, Math.round(v.cmdTrainerStatus[17] || 0)));
      const ptr = ex.cmd_best_weights_ptr();
      const len = ex.cmd_best_weights_len();
      const wView = new Float32Array(ex.memory.buffer, ptr, len);
      return {
        weights: Array.from(wView, (x) => Number(x.toFixed(5))),
        status: Array.from(v.cmdTrainerStatus, (x) => (Number.isFinite(x) ? Number(x.toFixed(4)) : 0)),
        history: Array.from(v.cmdTrainerHistory.subarray(0, historyLen * 3), (x) => Number(x.toFixed(3))),
        historyStride: 3,
        popFitness: Array.from(v.cmdTrainerPopFitness.subarray(0, popSize), (x) => Number(x.toFixed(2))),
        examDetails: Array.from(v.cmdTrainerExamDetails.subarray(0, examRuns * 4), (x) => Number(x.toFixed(3))),
        historyLen,
      };
    },
    restoreCmdTrainerSnapshot(hiddenSize, snap) {
      if (!snap || !Array.isArray(snap.weights) || snap.weights.length < 100) return false;
      snap={...snap,weights:upgradeWeights(true,hiddenSize,snap.weights)};
      const ptr = ex.cmd_best_weights_ptr();
      const wView = new Float32Array(ex.memory.buffer, ptr, snap.weights.length);
      for (let i = 0; i < wView.length; i++) wView[i] = Number(snap.weights[i]) || 0;
      ex.cmd_apply_imported_weights(hiddenSize);

      const v = ensureViews();
      v.cmdTrainerStatus[27]=0;
      if (Array.isArray(snap.status)) {
        const n = Math.min(v.cmdTrainerStatus.length, snap.status.length);
        for (let i = 0; i < n; i++) v.cmdTrainerStatus[i] = Number(snap.status[i]) || 0;
      } else if (typeof snap.generation === 'number') {
        v.cmdTrainerStatus[0] = snap.generation;
      }
      let historyLen = 0;
      if (Array.isArray(snap.history)) {
        const stride = snap.historyStride === 3 ? 3 : 2;
        historyLen = Math.min(MAX_HISTORY, Math.floor(snap.history.length / stride));
        for (let i = 0; i < historyLen; i++) {
          v.cmdTrainerHistory[i * 3] = Number(snap.history[i * stride]) || 0;
          v.cmdTrainerHistory[i * 3 + 1] = Number(snap.history[i * stride + 1]) || 0;
          v.cmdTrainerHistory[i * 3 + 2] = stride === 3 ? (Number(snap.history[i * 3 + 2]) || 0) : v.cmdTrainerHistory[i * 3 + 1];
        }
      }
      if (Array.isArray(snap.popFitness)) {
        const n = Math.min(48, snap.popFitness.length);
        for (let i = 0; i < n; i++) v.cmdTrainerPopFitness[i] = Number(snap.popFitness[i]) || 0;
      }
      if (Array.isArray(snap.examDetails)) {
        const n = Math.min(40, snap.examDetails.length);
        for (let i = 0; i < n; i++) v.cmdTrainerExamDetails[i] = Number(snap.examDetails[i]) || 0;
      }
      ex.cmd_finalize_restore(historyLen);
      return true;
    },

    // === Multi-Core Web Worker Parallel Generation & Exam Bridge ===
    beginParallelGen(mode) {
      if (mode === 'commander') ex.cmd_trainer_begin_parallel_gen();
      else ex.trainer_begin_parallel_gen();
    },
    getGenSeed(mode) {
      if (mode === 'commander') {
        return [ex.cmd_trainer_gen_seed_lo() >>> 0, ex.cmd_trainer_gen_seed_hi() >>> 0];
      }
      return [ex.trainer_gen_seed_lo() >>> 0, ex.trainer_gen_seed_hi() >>> 0];
    },
    copyPopCandidateWeights(mode, idx) {
      const len = mode === 'commander' ? ex.cmd_best_weights_len() : ex.nn_best_weights_len();
      const ptr = mode === 'commander'
        ? ex.cmd_trainer_pop_weights_ptr(idx)
        : ex.trainer_pop_weights_ptr(idx);
      return new Float32Array(ex.memory.buffer, ptr, len).slice();
    },
    copyBestWeightsForExam(mode) {
      const len = mode === 'commander' ? ex.cmd_best_weights_len() : ex.nn_best_weights_len();
      const ptr = mode === 'commander' ? ex.cmd_best_weights_ptr() : ex.nn_best_weights_ptr();
      return new Float32Array(ex.memory.buffer, ptr, len).slice();
    },
    submitParallelEval(mode, idx, r) {
      if (mode === 'commander') {
        return ex.cmd_trainer_submit_eval(
          idx, r[0], r[1], r[2], r[3], r[4], r[5],
          r[6], r[7], r[8], r[9], r[10], r[11], r[12] ?? 0,
        ) !== 0;
      }
      return ex.trainer_submit_eval(
        idx, r[0], r[1], r[2], r[3], r[4], r[5], r[6],
        r[7], r[8], r[9], r[10], r[11], r[12], r[13] ?? 0,
      ) !== 0;
    },
    applyParallelExamResults(mode, results) {
      const n = results.length;
      if (mode === 'commander') {
        for (let i = 0; i < n; i++) {
          const r = results[i];
          ex.cmd_trainer_apply_exam_run(i, n, r[0], r[1], r[2], r[3], r[5]);
        }
      } else {
        for (let i = 0; i < n; i++) {
          const r = results[i];
          ex.trainer_apply_exam_run(i, n, r[0], r[1], r[2], r[3], r[4], r[5], r[6]);
        }
      }
    },
    readCmdTelemetry() {
      const t = ensureViews().cmdTelemetry;
      return {
        enabled: t[0] > 0.5,
        hiddenSize: Math.round(t[1]),
        weightCount: Math.round(t[2]),
        primaryZone: Math.round(t[3]),
        secondaryZone: Math.round(t[4]),
        lastBuyKind: Math.round(t[5]),
        decisionSeq: Math.round(t[6]),
        spottedEnemies: Math.round(t[7]),
        inputs: t.subarray(8, 29),
        hidden: t.subarray(29, 45),
        outputs: t.subarray(45, 57),
      };
    },
    readCmdTrainerStatus() {
      const s = ensureViews().cmdTrainerStatus;
      return {
        generation: Math.round(s[0]),
        evalIndex: Math.round(s[1]),
        popSize: Math.round(s[2]),
        bestFitness: s[3],
        avgFitness: s[4],
        allTimeBest: s[5] < -1e8 ? 0 : s[5],
        bestZones: s[6],
        bestScoreLead: s[7],
        bestForceRatio: s[8],
        bestRefunds: s[9],
        weightCount: Math.round(s[10]),
        historyLen: Math.round(s[11]),
        examWinRate: s[12],
        examAvgFitness: s[13],
        examAvgZones: s[14],
        examAvgForceRatio: s[15],
        examScoreLead: s[16],
        examRuns: Math.round(s[17]),
        genMinFitness: s[18] || 0,
        fitnessStd: s[19] || 0,
        stagnationGens: Math.round(s[20] || 0),
        bestComp: [s[21] || 0, s[22] || 0, s[23] || 0, s[24] || 0, s[25] || 0, s[26] || 0, s[27] || 0],
      };
    },
    readNnTelemetry() {
      const t = ensureViews().nnTelemetry;
      return {
        enabled: t[0] > 0.5,
        hiddenSize: Math.round(t[1]),
        weightCount: Math.round(t[2]),
        inspectedUnitId: Math.round(t[3]),
        inputs: t.subarray(4, 24),
        hidden: t.subarray(24, 40),
        outputs: t.subarray(40, 46),
      };
    },
    readTrainerStatus() {
      const s = ensureViews().trainerStatus;
      return {
        generation: Math.round(s[0]),
        evalIndex: Math.round(s[1]),
        popSize: Math.round(s[2]),
        bestFitness: s[3],
        avgFitness: s[4],
        allTimeBest: s[5] < -1e8 ? 0 : s[5],
        bestKills: s[6],
        bestDamage: s[7],
        bestSurvival: s[8],
        bestResupplies: s[9],
        weightCount: Math.round(s[10]),
        historyLen: Math.round(s[11]),
        examWinRate: s[12],
        examAvgFitness: s[13],
        examAvgKills: s[14],
        examAvgSurvival: s[15],
        examScoreLead: s[16],
        examRuns: Math.round(s[17]),
        genMinFitness: s[18] || 0,
        fitnessStd: s[19] || 0,
        stagnationGens: Math.round(s[20] || 0),
        bestComp: [s[21] || 0, s[22] || 0, s[23] || 0, s[24] || 0, s[25] || 0, s[26] || 0, s[27] || 0],
      };
    },
    readHud() {
      const h = ensureViews().hud;
      return {
        matchTime: h[0],
        scoreBlue: h[1],
        scoreRed: h[2],
        rateBlue: h[3],
        rateRed: h[4],
        winner: Math.round(h[5]),
        winReason: Math.round(h[6]),
        reqBlue: h[7],
        reqRed: h[8],
        unitsBlue: Math.round(h[9]),
        unitsRed: Math.round(h[10]),
        selectedCount: Math.round(h[11]),
        selectedPrimaryId: Math.round(h[12]),
        selectedKind: Math.round(h[13]),
        selectedHp: h[14],
        selectedMaxHp: h[15],
        selectedAmmo: h[16],
        selectedMaxAmmo: h[17],
        selectedCargo: Math.round(h[18]),
        selectedOrder: Math.round(h[19]),
        sfxFlags: Math.round(h[20]),
        renderUnitTotal: Math.round(h[21]),
        renderProjCount: Math.round(h[22]),
        renderParticleCount: Math.round(h[23]),
        renderBeamCount: Math.round(h[24]),
        kindOffsets: Array.from(h.subarray(25,33),Math.round),
        kindCounts: Array.from(h.subarray(33,41),Math.round),
        aiBlueEnabled: h[41] > 0.5,
        paused: h[42] > 0.5,
        simSpeed: h[43],
        tickCount: Math.round(h[44]),
        supportRefundCount: Math.round(h[45] || 0),
        supportRefundLast: h[46] || 0,
        selectedSpeedKmh: h[47] || 0,
        selectedMaxSpeedKmh: h[48] || 0,
        selectedAccelMs2: h[49] || 0,
      };
    },
  };
}
