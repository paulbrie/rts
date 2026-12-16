// Presentation-only Web Audio cues. No audio state crosses into the simulation.
import { SFX } from './wasm-bridge.js';
import { createRotorMix } from './rotor-audio.js';

// Each cue has a distinctive contour and texture, even at low volume.
const UNIT_CUES = [
  // Tank: low metallic latch and a short weighty answer.
  [[0, 154, 72, .13, 'triangle', .10], [.07, 270, 96, .08, 'square', .019]],
  // Attack helicopter: brisk, rising two-note rotor-like flutter.
  [[0, 235, 300, .085, 'triangle', .073], [.06, 370, 510, .13, 'triangle', .065]],
  // Transport helicopter: slower, rounded three-beat pulse.
  [[0, 175, 120, .095, 'sine', .10], [.075, 190, 139, .10, 'sine', .086], [.15, 228, 168, .12, 'sine', .07]],
  // Infantry: two quick, thin radio chirps.
  [[0, 840, 760, .048, 'triangle', .056], [.067, 640, 950, .079, 'triangle', .06]],
  // Support vehicle: soft, warm ascending service chime.
  [[0, 262, 262, .13, 'sine', .074], [.07, 392, 392, .16, 'sine', .071], [.14, 523, 523, .19, 'sine', .058]],
  // Mobile AA: crisp dual radar-lock ping.
  [[0, 740, 1120, .065, 'sine', .072], [.075, 980, 1340, .09, 'triangle', .065]],
  // 155mm Artillery: heavy low hydraulic breech lock.
  [[0, 115, 58, .17, 'triangle', .115], [.09, 195, 76, .11, 'sawtooth', .028]],
  [[0,205,126,.1,'triangle',.086],[.08,325,192,.12,'triangle',.052]],
];

export function createAudio() {
  let ctx = null;
  let bus = null;
  let muted = false;
  let unlocked = false;
  let noiseBuffer = null;
  const last = new Map();
  let rotors = null;

  function ensure() {
    if (muted || !unlocked) return null;
    if (!ctx) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return null;
      try {
        ctx = new Audio();
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -15;
        limiter.ratio.value = 6;
        bus = ctx.createGain();
        bus.gain.value = .72;
        bus.connect(limiter).connect(ctx.destination);
        rotors = createRotorMix(ctx, bus);
      } catch {
        ctx = null;
        return null;
      }
    }
    return ctx;
  }

  function unlock() {
    unlocked = true;
    const c = ensure();
    if (!c) return;
    const clear = () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    if (c.state === 'running') clear();
    else c.resume().then(() => { if (c.state === 'running') clear(); }).catch(() => {});
  }
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);

  function cueTime(key, interval) {
    const c = ensure();
    if (!c || c.state === 'closed') return null;
    const now = c.currentTime;
    if (now - (last.get(key) ?? -Infinity) < interval) return null;
    last.set(key, now);
    return now + .008;
  }

  function envelope(source, t, duration, level) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + .008);
    g.gain.exponentialRampToValueAtTime(.0001, t + duration);
    source.connect(g).connect(bus);
  }

  function tone(t, from, to, duration, waveform, level) {
    const osc = ctx.createOscillator();
    osc.type = waveform;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + duration);
    envelope(osc, t, duration, level);
    osc.start(t);
    osc.stop(t + duration);
  }

  function air(t, duration, frequency, level, type = 'bandpass') {
    if (!noiseBuffer) {
      noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .5), ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    source.connect(filter);
    envelope(filter, t, duration, level);
    source.start(t, Math.random() * .12);
    source.stop(t + duration);
  }

  const effects = [
    [SFX.CANNON, .16, t => { air(t, .15, 460, .085, 'lowpass'); tone(t, 103, 36, .23, 'triangle', .125); }],
    [SFX.ROCKET, .16, t => { air(t, .17, 1200, .075); tone(t, 185, 540, .14, 'triangle', .075); }],
    [SFX.RIFLE, .15, t => { for (const d of [0, .045, .09]) air(t + d, .034, 2200, .065); }],
    [SFX.EXPLOSION, .18, t => { air(t, .31, 300, .14, 'lowpass'); tone(t, 82, 28, .28, 'sine', .14); }],
    [SFX.CAPTURE, .25, t => { tone(t, 523, 523, .21, 'sine', .10); tone(t + .11, 784, 784, .27, 'triangle', .073); }],
    [SFX.AIRLIFT, .26, t => { air(t, .23, 570, .058); tone(t, 150, 225, .12, 'sine', .087); tone(t + .085, 210, 425, .20, 'triangle', .059); }],
    [SFX.VICTORY, .5, t => { for (const [i, f] of [392, 523, 659, 784].entries()) tone(t + i * .105, f, f, .29, 'triangle', .093); }],
    [SFX.REFUND, .35, t => { tone(t, 523, 523, .11, 'sine', .078); tone(t + .08, 659, 784, .19, 'triangle', .072); }],
  ];

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) rotors?.clear();
  });

  return {
    updateRotors(units, count, camera, paused) {
      if (muted || paused || document.hidden) {
        rotors?.clear();
        return;
      }
      if (ctx?.state === 'running') rotors.update(units, count, camera);
    },
    isMuted: () => muted,
    toggleMute() {
      muted = !muted;
      if (bus) {
        bus.gain.cancelScheduledValues(ctx.currentTime);
        bus.gain.setTargetAtTime(muted ? 0 : .72, ctx.currentTime, .008);
      }
      if (muted) rotors?.clear();
      else unlock();
      return muted;
    },
    playUnit(kind, action) {
      const signature = UNIT_CUES[kind];
      if (!signature || (action !== 'select' && action !== 'deploy')) return;
      const t = cueTime(action, action === 'select' ? .12 : .15);
      if (t === null) return;
      const deploy = action === 'deploy';
      const pitch = deploy ? 1 : .93;
      for (const [offset, from, to, duration, waveform, level] of signature) {
        tone(t + offset, from * pitch, to * pitch, duration, waveform, level * (deploy ? 1 : .7));
      }
      if (deploy) air(t, .105, kind === 3 ? 2100 : 620, .032);
    },
    playFlags(flags) {
      for (const [flag, interval, play] of effects) {
        if (!(flags & flag)) continue;
        const t = cueTime(flag, interval);
        if (t !== null) play(t);
      }
    },
  };
}
