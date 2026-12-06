// Antigravity Launcher — Procedural Web Audio Sound Engine
// Crafted dual-motif notification synthesizer:
//   - "complete": Ascending D-Major-9 crystal arpeggio (D5 -> F#5 -> A5 -> D6 + E6 shimmer)
//   - "question": Warm inquisitive Rhodes/marimba double-chime (G4 -> B4 + F#5 suspended halo)
(function (root) {
  'use strict';

  const G = root || (typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
  if (!G) return;

  const SOUND_PROFILES = Object.freeze({
    complete: Object.freeze({
      id: 'complete',
      totalDurationSec: 1.15,
      notes: Object.freeze([
        Object.freeze({ freq: 587.33, offset: 0.000, gain: 0.26, attack: 0.008, decay: 0.38, filterStart: 3200, filterEnd: 1350, pan: -0.18, overtone2: 0.14, overtone3: 0.042 }),
        Object.freeze({ freq: 739.99, offset: 0.082, gain: 0.28, attack: 0.008, decay: 0.42, filterStart: 3500, filterEnd: 1450, pan: -0.05, overtone2: 0.15, overtone3: 0.045 }),
        Object.freeze({ freq: 880.00, offset: 0.168, gain: 0.30, attack: 0.008, decay: 0.48, filterStart: 3800, filterEnd: 1550, pan:  0.08, overtone2: 0.16, overtone3: 0.050 }),
        Object.freeze({ freq: 1174.66, offset: 0.262, gain: 0.34, attack: 0.010, decay: 0.80, filterStart: 4200, filterEnd: 1600, pan:  0.18, overtone2: 0.13, overtone3: 0.040, detuneCents: 2.5 }),
        Object.freeze({ freq: 1318.51, offset: 0.302, gain: 0.07, attack: 0.024, decay: 0.74, filterStart: 3600, filterEnd: 1400, pan:  0.22, overtone2: 0.05, overtone3: 0.000, detuneCents: -2.0 }),
      ]),
    }),
    question: Object.freeze({
      id: 'question',
      totalDurationSec: 0.82,
      notes: Object.freeze([
        Object.freeze({ freq: 392.00, offset: 0.000, gain: 0.34, attack: 0.009, decay: 0.28, filterStart: 1850, filterEnd: 740, pan: -0.10, warmTri: 0.24, tapOctave: 0.18 }),
        Object.freeze({ freq: 493.88, offset: 0.172, gain: 0.38, attack: 0.010, decay: 0.54, filterStart: 2050, filterEnd: 820, pan:  0.10, warmTri: 0.24, tapOctave: 0.16 }),
        Object.freeze({ freq: 739.99, offset: 0.184, gain: 0.09, attack: 0.020, decay: 0.50, filterStart: 2400, filterEnd: 1100, pan:  0.14, warmTri: 0.00, tapOctave: 0.00, detuneCents: 1.8 }),
      ]),
    }),
  });

  function clampVolume(v, fallback = 0.75) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    if (n <= 0) return 0;
    if (n > 1) return n <= 100 ? Math.min(1, n / 100) : 1;
    return n;
  }

  function createSoundEngine(options = {}) {
    const win = options.win || (typeof window !== 'undefined' ? window : G);
    const doc = options.doc || win?.document || null;
    const AudioCtxCtor = options.AudioContext || win?.AudioContext || win?.webkitAudioContext || null;
    const minGapMs = Number.isFinite(options.minGapMs) ? Math.max(0, options.minGapMs) : 900;

    let ctx = null;
    let masterGain = null;
    let compressor = null;
    let gestureBound = false;
    let unbindGesture = null;
    let destroyed = false;
    const lastPlayedAt = Object.create(null);

    function ensureContext() {
      if (destroyed || !AudioCtxCtor) return null;
      if (ctx && ctx.state === 'closed') {
        ctx = null;
        masterGain = null;
        compressor = null;
      }
      if (!ctx) {
        try {
          ctx = new AudioCtxCtor();
          compressor = typeof ctx.createDynamicsCompressor === 'function'
            ? ctx.createDynamicsCompressor()
            : null;
          masterGain = ctx.createGain();
          if (compressor) {
            compressor.threshold.value = -10;
            compressor.knee.value = 14;
            compressor.ratio.value = 4;
            compressor.attack.value = 0.004;
            compressor.release.value = 0.12;
            masterGain.connect(compressor);
            compressor.connect(ctx.destination);
          } else {
            masterGain.connect(ctx.destination);
          }
        } catch {
          ctx = null;
          masterGain = null;
          compressor = null;
          return null;
        }
      }
      return ctx;
    }

    function unlock() {
      const c = ensureContext();
      if (!c) return Promise.resolve(false);
      if (c.state === 'running') return Promise.resolve(true);
      if (typeof c.resume !== 'function') return Promise.resolve(c.state === 'running');
      return Promise.resolve(c.resume())
        .then(() => c.state === 'running')
        .catch(() => false);
    }

    function bindGestureUnlock() {
      if (gestureBound || !doc || typeof doc.addEventListener !== 'function') return;
      gestureBound = true;
      const onGesture = () => {
        if (destroyed) return;
        unlock();
      };
      doc.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
      doc.addEventListener('keydown', onGesture, { capture: true, passive: true });
      unbindGesture = () => {
        doc.removeEventListener('pointerdown', onGesture, { capture: true });
        doc.removeEventListener('keydown', onGesture, { capture: true });
      };
    }

    function makeOutputNode(c, pan) {
      if (typeof c.createStereoPanner === 'function' && Number.isFinite(pan) && pan !== 0) {
        const panner = c.createStereoPanner();
        panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), c.currentTime);
        panner.connect(masterGain);
        return panner;
      }
      return masterGain;
    }

    function scheduleCrystalVoice(c, spec, baseTime) {
      const t0 = baseTime + spec.offset;
      const stopAt = t0 + spec.attack + spec.decay + 0.08;
      const dest = makeOutputNode(c, spec.pan);

      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.setValueAtTime(0.7, t0);
      filter.frequency.setValueAtTime(spec.filterStart, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(240, spec.filterEnd), t0 + spec.attack + spec.decay);
      filter.connect(dest);

      // 1) Pure fundamental sine body
      const env1 = c.createGain();
      env1.gain.setValueAtTime(0.0001, t0);
      env1.gain.linearRampToValueAtTime(spec.gain, t0 + spec.attack);
      env1.gain.exponentialRampToValueAtTime(0.0001, t0 + spec.attack + spec.decay);
      env1.connect(filter);

      const osc1 = c.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(spec.freq, t0);
      if (spec.detuneCents) osc1.detune.setValueAtTime(spec.detuneCents, t0);
      osc1.connect(env1);
      osc1.start(t0);
      osc1.stop(stopAt);

      // 2) Crystalline 2nd harmonic (triangle, faster decay)
      if (spec.overtone2 > 0) {
        const env2 = c.createGain();
        const peak2 = spec.gain * spec.overtone2;
        env2.gain.setValueAtTime(0.0001, t0);
        env2.gain.linearRampToValueAtTime(peak2, t0 + spec.attack * 0.85);
        env2.gain.exponentialRampToValueAtTime(0.0001, t0 + spec.attack + spec.decay * 0.56);
        env2.connect(filter);

        const osc2 = c.createOscillator();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(spec.freq * 2, t0);
        osc2.connect(env2);
        osc2.start(t0);
        osc2.stop(stopAt);
      }

      // 3) Airy 3rd partial bell shimmer (micro-detuned, short sparkle)
      if (spec.overtone3 > 0) {
        const env3 = c.createGain();
        const peak3 = spec.gain * spec.overtone3;
        env3.gain.setValueAtTime(0.0001, t0);
        env3.gain.linearRampToValueAtTime(peak3, t0 + Math.min(0.006, spec.attack));
        env3.gain.exponentialRampToValueAtTime(0.0001, t0 + spec.attack + Math.min(0.22, spec.decay * 0.34));
        env3.connect(filter);

        const osc3 = c.createOscillator();
        osc3.type = 'sine';
        osc3.frequency.setValueAtTime(spec.freq * 3, t0);
        osc3.detune.setValueAtTime(3.2, t0);
        osc3.connect(env3);
        osc3.start(t0);
        osc3.stop(stopAt);
      }
    }

    function scheduleWarmChimeVoice(c, spec, baseTime) {
      const t0 = baseTime + spec.offset;
      const stopAt = t0 + spec.attack + spec.decay + 0.08;
      const dest = makeOutputNode(c, spec.pan);

      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.setValueAtTime(0.6, t0);
      filter.frequency.setValueAtTime(spec.filterStart, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(220, spec.filterEnd), t0 + spec.attack + spec.decay);
      filter.connect(dest);

      // 1) Rounded fundamental sine
      const env1 = c.createGain();
      env1.gain.setValueAtTime(0.0001, t0);
      env1.gain.linearRampToValueAtTime(spec.gain, t0 + spec.attack);
      env1.gain.exponentialRampToValueAtTime(0.0001, t0 + spec.attack + spec.decay);
      env1.connect(filter);

      const osc1 = c.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(spec.freq, t0);
      if (spec.detuneCents) osc1.detune.setValueAtTime(spec.detuneCents, t0);
      osc1.connect(env1);
      osc1.start(t0);
      osc1.stop(stopAt);

      // 2) Velvety Rhodes/wood body (triangle at unison)
      if (spec.warmTri > 0) {
        const envT = c.createGain();
        envT.gain.setValueAtTime(0.0001, t0);
        envT.gain.linearRampToValueAtTime(spec.gain * spec.warmTri, t0 + spec.attack);
        envT.gain.exponentialRampToValueAtTime(0.0001, t0 + spec.attack + spec.decay * 0.65);
        envT.connect(filter);

        const oscT = c.createOscillator();
        oscT.type = 'triangle';
        oscT.frequency.setValueAtTime(spec.freq, t0);
        oscT.connect(envT);
        oscT.start(t0);
        oscT.stop(stopAt);
      }

      // 3) Gentle tactile mallet tap (octave transient)
      if (spec.tapOctave > 0) {
        const envTap = c.createGain();
        envTap.gain.setValueAtTime(0.0001, t0);
        envTap.gain.linearRampToValueAtTime(spec.gain * spec.tapOctave, t0 + 0.005);
        envTap.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.095);
        envTap.connect(filter);

        const oscTap = c.createOscillator();
        oscTap.type = 'sine';
        oscTap.frequency.setValueAtTime(spec.freq * 2, t0);
        oscTap.connect(envTap);
        oscTap.start(t0);
        oscTap.stop(t0 + 0.14);
      }
    }

    async function play(kind, playOpts = {}) {
      const profile = SOUND_PROFILES[kind];
      if (!profile) return { played: false, reason: 'unknown-kind', kind };
      const volume = clampVolume(playOpts.volume, 0.75);
      if (volume <= 0) return { played: false, reason: 'muted', kind };

      const now = Date.now();
      const force = Boolean(playOpts.force);
      if (!force && minGapMs > 0 && lastPlayedAt[kind] && (now - lastPlayedAt[kind]) < minGapMs) {
        return { played: false, reason: 'cooldown', kind };
      }

      const c = ensureContext();
      if (!c) return { played: false, reason: 'no-audio-context', kind };

      if (c.state === 'suspended' && typeof c.resume === 'function') {
        try {
          await Promise.race([
            c.resume(),
            new Promise((resolve) => setTimeout(resolve, 180)),
          ]);
        } catch {
          /* ignore */
        }
      }
      if (c.state !== 'running') {
        return { played: false, reason: 'context-suspended', state: c.state, kind };
      }

      lastPlayedAt[kind] = now;
      const baseTime = c.currentTime + 0.012;
      masterGain.gain.setValueAtTime(volume * 0.88, baseTime);

      const scheduler = kind === 'complete' ? scheduleCrystalVoice : scheduleWarmChimeVoice;
      for (const spec of profile.notes) {
        scheduler(c, spec, baseTime);
      }
      return { played: true, state: c.state, kind, volume };
    }

    function destroy() {
      destroyed = true;
      if (typeof unbindGesture === 'function') {
        try { unbindGesture(); } catch {}
        unbindGesture = null;
      }
      if (ctx && typeof ctx.close === 'function' && ctx.state !== 'closed') {
        try { ctx.close(); } catch {}
      }
      ctx = null;
      masterGain = null;
      compressor = null;
    }

    if (options.autoUnlock !== false) bindGestureUnlock();

    return {
      play,
      playComplete: (o) => play('complete', o),
      playQuestion: (o) => play('question', o),
      unlock,
      destroy,
      getState: () => ({ contextState: ctx ? ctx.state : 'uninitialized', destroyed }),
    };
  }

  const api = {
    SOUND_PROFILES,
    clampVolume,
    createSoundEngine,
  };

  G.AGSoundEngine = api;
  G.__agLauncherSoundEngine = api;
  if (typeof window !== 'undefined') {
    window.AGSoundEngine = api;
    window.__agLauncherSoundEngine = api;
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
