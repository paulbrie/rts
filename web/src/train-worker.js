// Dedicated CPU-core Web Worker running an isolated compiled Rust WASM instance
// for parallel neuroevolution candidate evaluation & parallel multi-seed Exams.

import {pilotModes} from './network-library.js';
import {applyWorkerMatchup} from './matchup.js';
import {configure} from './settings-schema.js';
let ex = null;
let startingUnits = 14;
let wPtr = 0;
let rPtr = 0;
let weightsView = null;
let resultView = null;
let cachedBuf = null;

function ensureViews() {
  if (!wPtr) {
    // Allocate WorkerScratch in Rust WASM FIRST before reading memory.buffer (heap may grow on first call!)
    wPtr = ex.worker_weights_ptr();
    rPtr = ex.worker_result_ptr();
  }
  const buf = ex.memory.buffer;
  if (buf !== cachedBuf) {
    cachedBuf = buf;
    weightsView = new Float32Array(buf, wPtr, 556);
    resultView = new Float32Array(buf, rPtr, 16);
  }
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    try {
      const instance = await WebAssembly.instantiate(msg.module, {});
      ex = instance.exports;
      // A reinitialized worker needs its own scratch buffers and pointers.
      wPtr = rPtr = 0;
      cachedBuf = null;
      configure(ex,msg.settings);
      startingUnits=msg.settings[7].startingUnits;
      ensureViews();
      self.postMessage({ type: 'ready', workerId: msg.workerId });
    } catch (err) {
      self.postMessage({ type: 'error', workerId: msg.workerId, error: String(err) });
    }
    return;
  }

  if (msg.type === 'eval') {
    try {
      if (!ex) throw Error('Worker not initialized');
    const t0 = performance.now();
    if(msg.teams!==undefined)applyWorkerMatchup(ex,msg.teams);
    ensureViews();
    const { jobId, epoch, mode, idx, hiddenSize, seedLo, seedHi, cfg, weights } = msg;

    ex.worker_end_policy?.(cfg.matchEnd===false?0:1,cfg.heliStop??0);
    if(cfg.fullMatch&&!ex.worker_full_match)throw Error('Refresh to load full-match training.');
    ex.worker_full_match?.(cfg.fullMatch?1:0);
    let trace;
    // Unit exams need a starting example of every pilot. Commander runs use match rules.
    ex.sim_setting(7,19,mode==='commander'?startingUnits:14);
    if (mode === 'commander') {
      ex.worker_set_cmd_config(
        cfg.scenario,
        hiddenSize,
        cfg.evalTicks,
        cfg.wZoneControl,
        cfg.wScoreLead,
        cfg.wAttrition,
        cfg.wSurvival,
        cfg.wEconomy,
        cfg.wWinBonus,
        cfg.wCapture ?? 0,
      );
      weightsView.set(weights);
      ex.worker_eval_cmd(hiddenSize, seedLo >>> 0, seedHi >>> 0);
    } else {
      ex.worker_select_pilot(pilotModes.indexOf(mode));
      ex.worker_set_heli_config(
        cfg.scenario,
        hiddenSize,
        cfg.evalTicks,
        cfg.wArmorKill,
        cfg.wDamage,
        cfg.wSurvival,
        cfg.wResupply,
        cfg.wZoneScore,
        cfg.wStandoff,
        cfg.wCapture ?? 0,
      );
      weightsView.set(weights);
      if(mode==='attack-heli' && idx===0 && ex.worker_eval_traced){
        ex.worker_eval_traced(hiddenSize,seedLo>>>0,seedHi>>>0);
        trace=Array.from(new Float32Array(ex.memory.buffer,ex.worker_trace_ptr(),ex.worker_trace_len()));
      }else ex.worker_eval_heli(hiddenSize, seedLo >>> 0, seedHi >>> 0);
    }

    ensureViews();
    const res = resultView.slice(0, 14);
    const ms = performance.now() - t0;
    self.postMessage(
      { type: 'result', jobId, epoch, mode, idx, trace, elapsedTicks:ex.worker_elapsed_ticks?.(), result: res, ms },
      [res.buffer],
    );
    } catch (error) {
      self.postMessage({type:'error', jobId:msg.jobId, epoch:msg.epoch, error:String(error)});
    }
  }
};
