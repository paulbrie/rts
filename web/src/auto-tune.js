// Only adjust evolution settings. Preserve the user's scoring weights and
// restore their chosen mutation settings once a new champion is found.
export function restoreMutation(cfg) {
  if (!cfg.tuning) return false;
  cfg.mutationSigma = cfg.tuning.sigma;
  cfg.mutationRate = cfg.tuning.rate;
  delete cfg.tuning;
  return true;
}

export function tuneMutation(cfg, { generation, stagnationGens, fitnessStd }) {
  if (cfg.autoTune === false) return false;
  if (!generation || !stagnationGens) return restoreMutation(cfg);
  const stalled = stagnationGens >= 6;
  const narrow = generation >= 3 && fitnessStd < 3.5;
  if (!stalled && !narrow) return false;

  const state = cfg.tuning ?? {
    sigma: cfg.mutationSigma, rate: cfg.mutationRate,
    lastGen: -6, lastChange: null,
  };
  if (generation - state.lastGen < 6) return false;
  const preferStrength = stalled && state.lastChange !== 'strength';
  if (cfg.mutationSigma < 0.65 && (preferStrength || cfg.mutationRate >= 0.40)) {
    cfg.mutationSigma = Math.min(65, Math.round(cfg.mutationSigma * 100) + 12) / 100;
    state.lastChange = 'strength';
  } else if (cfg.mutationRate < 0.40) {
    cfg.mutationRate = Math.min(40, Math.round(cfg.mutationRate * 100) + 8) / 100;
    state.lastChange = 'rate';
  } else {
    return false;
  }
  state.lastGen = generation;
  cfg.tuning = state;
  return true;
}
