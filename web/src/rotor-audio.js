// Browser-only ambience. Read positions from the renderer; never write simulator state.
import { UNIT_STRIDE_FLOATS } from './wasm-bridge.js';

const rotorFiles = [
  null,
  new URL('../audio/attack-rotor.wav', import.meta.url),
  new URL('../audio/transport-rotor.wav', import.meta.url),
];
const MAX_VOICES = 4;
const FAR = 480;
const NEAR = 55;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function nearestRotors(units, count, camera) {
  const { eye, right } = camera;
  const result = [];
  for (let i = 0; i < count; i++) {
    const o = i * UNIT_STRIDE_FLOATS;
    const kind = units[o + 8];
    // Friendly ambience only, so rotor noise never reveals an unseen opponent.
    if ((kind !== 1 && kind !== 2) || units[o + 9] !== 0) continue;
    const dx = units[o] - eye[0];
    const dy = units[o + 1] - eye[1];
    const dz = units[o + 2] - eye[2];
    const distance = Math.hypot(dx, dy, dz);
    if (distance >= FAR) continue;
    const fade = clamp((FAR - distance) / (FAR - NEAR), 0, 1);
    result.push({
      id: units[o + 12], kind,
      level: .44 * fade ** 2,
      pan: clamp((dx * right[0] + dy * right[1] + dz * right[2]) / 185, -.85, .85),
      cutoff: 650 + 5600 * fade ** 2,
    });
  }
  return result.sort((a, b) => b.level - a.level).slice(0, MAX_VOICES);
}

export function createRotorMix(ctx, bus) {
  const buffers = new Map();
  const voices = new Map();
  let nextUpdate = 0;
  let loading = false;

  function load() {
    if (loading) return;
    loading = true;
    return Promise.allSettled([1, 2].map(async kind => {
      const response = await fetch(rotorFiles[kind]);
      if (!response.ok) throw new Error(`Rotor audio HTTP ${response.status}`);
      buffers.set(kind, await ctx.decodeAudioData(await response.arrayBuffer()));
    }));
  }

  function retire(id) {
    const voice = voices.get(id);
    if (!voice) return;
    voices.delete(id);
    const t = ctx.currentTime;
    voice.gain.gain.setTargetAtTime(0, t, .055);
    voice.src.stop(t + .24);
  }

  function add(heard) {
    const src = ctx.createBufferSource();
    src.buffer = buffers.get(heard.kind);
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = heard.cutoff;
    filter.Q.value = .35;
    src.connect(filter).connect(gain);
    const pan = ctx.createStereoPanner?.();
    if (pan) gain.connect(pan).connect(bus);
    else gain.connect(bus);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
      pan?.disconnect();
    };
    // Stagger copies so neighboring aircraft don't play in lockstep.
    src.start(0, Math.random() * src.buffer.duration);
    const voice = { src, gain, filter, pan, kind: heard.kind };
    voices.set(heard.id, voice);
    return voice;
  }

  return {
    load,
    clear() {
      for (const id of voices.keys()) retire(id);
      nextUpdate = 0;
    },
    update(units, count, camera) {
      load();
      const t = ctx.currentTime;
      if (t < nextUpdate || buffers.size === 0) return;
      nextUpdate = t + .075;
      const audible = nearestRotors(units, count, camera).filter(h => buffers.has(h.kind));
      const active = new Set(audible.map(h => h.id));
      for (const id of voices.keys()) if (!active.has(id)) retire(id);
      const scale = 1 / Math.sqrt(audible.length || 1);
      for (const heard of audible) {
        if (voices.has(heard.id) && voices.get(heard.id).kind !== heard.kind) retire(heard.id);
        const v = voices.get(heard.id) || add(heard);
        v.gain.gain.setTargetAtTime(heard.level * scale, t, .055);
        v.filter.frequency.setTargetAtTime(heard.cutoff, t, .075);
        v.pan?.pan.setTargetAtTime(heard.pan, t, .06);
      }
    },
  };
}
