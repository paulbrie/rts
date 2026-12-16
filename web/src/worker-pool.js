// Multi-core Rust WASM Web Worker Pool for parallel neuroevolution & parallel Exams.
// Distributes population candidates across up to `navigator.hardwareConcurrency` CPU cores
// while keeping the main WebGPU render thread locked at 60 FPS.

export function createWorkerPool(wasmModule,settings,initialCount) {
  const maxHardwareCores = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4));
  const defaultWorkers = maxHardwareCores >= 4 ? Math.min(maxHardwareCores - 1, 12) : maxHardwareCores;

  const workers = []; // { id, worker, ready, busy, evals, avgMs, currentJob }
  const queue = [];
  let targetCount = defaultWorkers;
  let nextJobId = 1;
  let epoch = 1;

  // Live aggregate throughput tracking
  const recentCompletions = []; // timestamps in ms

  function dispose(entry) {
    clearTimeout(entry.timer);
    entry.worker.onmessage = entry.worker.onerror = entry.worker.onmessageerror = null;
    entry.worker.terminate();
  }

  function spawnWorker(id, retries=0) {
    const w = new Worker(new URL('./train-worker.js', import.meta.url), { type: 'module' });
    const entry = {
      id,
      worker: w,
      ready: false,
      busy: false,
      evals: 0,
      avgMs: 0,
      currentJob: null,
    };
    function failed(reason) {
      if (workers[id] !== entry) return;
      const job = entry.currentJob;
      dispose(entry);
      entry.ready = entry.busy = false;
      entry.currentJob = null;
      const error = new Error(reason || 'Training worker failed');
      if (job || retries < 1) {
        workers[id] = spawnWorker(id, job ? 0 : retries+1);
        if (job && job.epoch === epoch) {
          if (job.retried) job.reject(error);
          else { job.retried=true; queue.unshift(job); }
        }
      } else {
        entry.failed = error;
      }
      pump();
    }
    entry.timer=setTimeout(()=>failed('Worker startup timed out'),15000);
    w.onmessage = (ev) => {
      if(workers[id]!==entry)return;
      clearTimeout(entry.timer);
      const msg = ev.data;
      if (msg.type === 'ready') {
        entry.ready = true;
        pump();
      } else if (msg.type === 'error') {
        failed(msg.error);
      } else if (msg.type === 'result') {
        const job = entry.currentJob;
        entry.currentJob = null;
        entry.busy = false;
        entry.evals++;
        entry.avgMs = entry.avgMs === 0 ? msg.ms : entry.avgMs * 0.78 + msg.ms * 0.22;

        const now = performance.now();
        recentCompletions.push(now);
        while (recentCompletions.length > 0 && now - recentCompletions[0] > 3000) {
          recentCompletions.shift();
        }

        if (job && msg.epoch === epoch) {
          job.resolve(msg);
        }
        pump();
      }
    };
    w.onerror = err => failed(err.message);
    w.onmessageerror = () => failed('Unreadable worker result');
    entry.timeout = () => failed('Evaluation timed out');
    w.postMessage({ type: 'init', workerId: id, module: wasmModule, settings });
    return entry;
  }

  function resize(count) {
    const n = Math.max(1, Math.min(maxHardwareCores, Math.round(count)));
    targetCount = n;
    // When n === 1, we still allow 1 background worker so main thread WebGPU never stutters!
    while (workers.length < n) {
      workers.push(spawnWorker(workers.length));
    }
    while (workers.length > n) {
      const removed = workers.pop();
      if (removed.currentJob) {
        queue.unshift(removed.currentJob);
        removed.currentJob = null;
      }
      dispose(removed);
    }
    pump();
  }

  function pump() {
    if (workers.length && workers.every(w=>w.failed)) {
      for(const job of queue.splice(0))job.reject(workers[0].failed);
      return;
    }
    for (const entry of workers) {
      if (queue.length === 0) break;
      if (!entry.ready || entry.busy) continue;
      const job = queue.shift();
      if (job.epoch !== epoch) continue;
      entry.busy = true;
      entry.currentJob = job;
      entry.timer=setTimeout(entry.timeout,job.cfg?.fullMatch?Math.max(30000,job.cfg.evalTicks*1000/60):30000);
      const weightsCopy = job.weights.slice();
      // Each worker holds the lineup until the next run, including across seeds.
      const teams=job.teams??null;
      const updateTeams=entry.teams!==teams;
      entry.worker.postMessage(
        {
          type: 'eval',
          jobId: job.jobId,
          epoch: job.epoch,
          mode: job.mode,
          idx: job.idx,
          hiddenSize: job.hiddenSize,
          seedLo: job.seedLo,
          seedHi: job.seedHi,
          cfg: job.cfg,
          teams:updateTeams?teams:undefined,
          weights: weightsCopy,
        },
        [weightsCopy.buffer],
      );
      entry.teams=teams;
    }
  }

  function enqueue(payload) {
    return new Promise((resolve, reject) => {
      queue.push({
        ...payload,
        jobId: nextJobId++,
        epoch,
        resolve,
        reject,
      });
      pump();
    });
  }

  function cancelAll() {
    epoch++;
    for (const job of queue) job.reject(Error('Cancelled'));
    // A synchronous WASM evaluation cannot process a cancellation message.
    for (const entry of workers) {
      if(!entry.busy && !entry.failed)continue;
      entry.currentJob?.reject(Error('Cancelled'));
      dispose(entry);
      workers[entry.id]=spawnWorker(entry.id);
    }
    queue.length = 0;
  }

  function getStats() {
    const now = performance.now();
    while (recentCompletions.length > 0 && now - recentCompletions[0] > 3000) {
      recentCompletions.shift();
    }
    let busyCount = 0;
    let avgMsSum = 0;
    let avgMsCnt = 0;
    for (const w of workers) {
      if (w.busy) busyCount++;
      if (w.avgMs > 0) {
        avgMsSum += w.avgMs;
        avgMsCnt++;
      }
    }
    const evalsPerSec = recentCompletions.length > 0 ? recentCompletions.length / 3.0 : 0;
    const singleCoreEvalsPerSec = avgMsCnt > 0 ? 1000 / (avgMsSum / avgMsCnt) : 0;
    const speedup = singleCoreEvalsPerSec > 0 ? evalsPerSec / singleCoreEvalsPerSec : 0;
    return {
      maxHardwareCores,
      targetCount,
      busyCount,
      evalsPerSec,
      avgMs: avgMsCnt > 0 ? avgMsSum / avgMsCnt : 0,
      speedup,
      cores: workers.map((w) => ({ id: w.id, ready: w.ready, busy: w.busy, evals: w.evals, avgMs: w.avgMs })),
    };
  }

  // Spin up default pool immediately so parallel training & exams are instant!
  resize(initialCount??defaultWorkers);

  return {
    maxHardwareCores,
    defaultWorkers,
    resize,
    enqueue,
    cancelAll,
    getStats,
    getEpoch: () => epoch,
    destroy(){
      for(const job of queue.splice(0))job.reject(Error('Cancelled'));
      for(const entry of workers.splice(0)){
        entry.currentJob?.reject(Error('Cancelled'));
        dispose(entry);
      }
    },
  };
}
