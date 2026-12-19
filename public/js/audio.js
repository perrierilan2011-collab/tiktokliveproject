/* Moteur audio central — partagé par l'overlay, le studio et la page audio.
   - Un seul AudioContext (bus alertes / musique intégrée / voix).
   - Déverrouillage explicite (les navigateurs bloquent l'autoplay sans geste).
   - Sons synthétisés inclus (aucun fichier requis), lecture de fichiers/l yens,
     annonce vocale française et musique de fond intégrée (synthèse Web Audio). */
(function () {
  'use strict';

  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  let comp = null;
  let alertsBus = null;
  let musicBus = null;
  let musicGain = null;
  let unlocked = false;
  let mix = { master: 0.85, alerts: 1, voice: 1 };
  const listeners = new Set();
  const pendingUnlocks = [];
  const playing = new Set();

  function clamp01(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(1, v));
  }

  function emit() {
    if (!listeners.size) return;
    const s = getState();
    listeners.forEach((fn) => { try { fn(s); } catch { /* ignore */ } });
  }

  function getState() {
    // Si l'hôte (TikTok LIVE Studio, OBS, Chrome avec autoplay autorisé) a
    // laissé le contexte démarrer sans geste, on synchronise l'état sans
    // attendre un évènement onstatechange.
    if (ctx && ctx.state === 'running' && !unlocked) {
      unlocked = true;
      flushPending();
    }
    return {
      unlocked: !!unlocked && !!ctx && ctx.state === 'running',
      ctxState: ctx ? ctx.state : 'none',
      supported: !!AC,
      mix: { ...mix },
    };
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    try { fn(getState()); } catch { /* ignore */ }
    return () => listeners.delete(fn);
  }

  function buildGraph() {
    if (ctx) return ctx;
    if (!AC) return null;
    try {
      ctx = new AC();
      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 14;
      comp.ratio.value = 5;
      comp.attack.value = 0.003;
      comp.release.value = 0.18;
      comp.connect(ctx.destination);

      alertsBus = ctx.createGain();
      alertsBus.gain.value = 1;
      alertsBus.connect(comp);

      musicBus = ctx.createGain();
      musicBus.gain.value = 1;
      musicBus.connect(comp);

      ctx.onstatechange = () => {
        const was = unlocked;
        unlocked = ctx.state === 'running';
        if (unlocked) flushPending();
        if (was !== unlocked) emit();
      };
    } catch {
      ctx = null;
      return null;
    }
    return ctx;
  }

  function getCtx() {
    const c = buildGraph();
    if (!c) return null;
    if (c.state === 'suspended' && unlocked) {
      try { c.resume().catch(() => {}); } catch { /* ignore */ }
    }
    return c;
  }

  function flushPending() {
    while (pendingUnlocks.length) {
      const fn = pendingUnlocks.shift();
      try { fn(); } catch { /* ignore */ }
    }
  }

  function unlock() {
    const c = getCtx();
    if (!c) { emit(); return false; }
    if (c.state === 'running') {
      const changed = !unlocked;
      unlocked = true;
      flushPending();
      if (changed) emit();
      return true;
    }
    try {
      const p = c.resume();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          const now = c.state === 'running';
          if (now && !unlocked) { unlocked = true; flushPending(); emit(); }
        }).catch(() => {});
      }
    } catch { /* ignore */ }
    emit();
    return false;
  }

  window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  window.addEventListener('keydown', unlock, { capture: true });
  window.addEventListener('touchstart', unlock, { capture: true, passive: true });
  function autoUnlockAttempt() {
    try { unlock(); } catch { /* ignore */ }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) autoUnlockAttempt();
  });

  function setMix(next) {
    const n = next && typeof next === 'object' ? next : {};
    if (n.master != null) mix.master = clamp01(n.master);
    if (n.alerts != null) mix.alerts = clamp01(n.alerts);
    if (n.voice != null) mix.voice = clamp01(n.voice);
    emit();
  }

  // ── Synthèse ──────────────────────────────────────────────────────────────
  function tone(c, dest, o) {
    const type = o.type || 'sine';
    const f0 = o.f0 || 440;
    const f1 = o.f1 || f0;
    const start = o.start || c.currentTime;
    const dur = o.dur || 0.2;
    const peak = Math.max(0.0003, o.peak == null ? 0.25 : o.peak);
    const attack = o.attack || 0.008;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), start);
    if (f1 !== f0) {
      try { osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur); }
      catch { osc.frequency.linearRampToValueAtTime(Math.max(20, f1), start + dur); }
    }
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(peak, start + Math.min(attack, dur * 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(start);
    osc.stop(start + dur + 0.04);
  }

  function noise(c, dest, o) {
    const start = o.start || c.currentTime;
    const dur = o.dur || 0.3;
    const peak = Math.max(0.0003, o.peak == null ? 0.2 : o.peak);
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = o.filterType || 'bandpass';
    filter.Q.value = o.q == null ? 0.8 : o.q;
    filter.frequency.setValueAtTime(o.f0 || 500, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, o.f1 || 3500), start + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.05, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(start);
    src.stop(start + dur + 0.03);
  }

  function withOutput(vol, fn, bus) {
    const c = getCtx();
    if (!c) return;
    try { if (c.state === 'suspended' && unlocked) c.resume(); } catch { /* ignore */ }
    const out = c.createGain();
    out.gain.value = clamp01(vol);
    out.connect(bus || alertsBus || comp || c.destination);
    try { fn(c, out, c.currentTime + 0.02); } catch (err) { console.warn('[audio]', err); }
  }

  function synthTier(tier, vol) {
    withOutput(vol, (c, out, t) => {
      if (tier === 0) {
        tone(c, out, { type: 'sine', f0: 880, f1: 1320, start: t, dur: 0.09, peak: 0.35 });
        tone(c, out, { type: 'sine', f0: 1320, f1: 1760, start: t + 0.07, dur: 0.18, peak: 0.3 });
        tone(c, out, { type: 'triangle', f0: 2637, start: t + 0.07, dur: 0.16, peak: 0.06 });
      } else if (tier === 1) {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => {
          tone(c, out, { type: 'triangle', f0: f, start: t + i * 0.075, dur: i === 3 ? 0.5 : 0.24, peak: 0.26 });
          tone(c, out, { type: 'sine', f0: f * 2, start: t + i * 0.075, dur: 0.18, peak: 0.06 });
        });
        noise(c, out, { start: t, dur: 0.35, peak: 0.05, f0: 2000, f1: 7000, filterType: 'highpass' });
      } else if (tier === 2) {
        noise(c, out, { start: t, dur: 0.38, peak: 0.16, f0: 300, f1: 5200, q: 1.1 });
        tone(c, out, { type: 'sawtooth', f0: 110, f1: 330, start: t, dur: 0.32, peak: 0.12 });
        const chord = [261.63, 329.63, 392.0, 523.25];
        chord.forEach((f, i) => {
          tone(c, out, { type: 'triangle', f0: f, start: t + 0.16 + i * 0.02, dur: 0.75, peak: 0.16 });
          tone(c, out, { type: 'sawtooth', f0: f / 2, start: t + 0.16, dur: 0.55, peak: 0.045 });
        });
        tone(c, out, { type: 'sine', f0: 140, f1: 48, start: t + 0.16, dur: 0.32, peak: 0.42 });
        [1046.5, 1318.5, 1568].forEach((f, i) => tone(c, out, { type: 'sine', f0: f, start: t + 0.38 + i * 0.06, dur: 0.3, peak: 0.07 }));
      } else {
        noise(c, out, { start: t, dur: 0.8, peak: 0.24, f0: 120, f1: 1800, q: 0.6, filterType: 'lowpass' });
        tone(c, out, { type: 'sine', f0: 120, f1: 36, start: t, dur: 0.6, peak: 0.6 });
        const brass = [130.81, 196.0, 261.63, 329.63, 392.0];
        brass.forEach(f => {
          tone(c, out, { type: 'sawtooth', f0: f, start: t + 0.04, dur: 0.75, peak: 0.085 });
          tone(c, out, { type: 'triangle', f0: f * 2, start: t + 0.04, dur: 0.65, peak: 0.07 });
        });
        const run = [523.25, 587.33, 659.25, 783.99, 1046.5, 1318.5];
        run.forEach((f, i) => {
          tone(c, out, { type: 'square', f0: f, start: t + 0.32 + i * 0.06, dur: 0.22, peak: 0.07 });
          tone(c, out, { type: 'triangle', f0: f, start: t + 0.32 + i * 0.06, dur: 0.3, peak: 0.16 });
        });
        const final = [523.25, 659.25, 783.99, 1046.5, 1568];
        final.forEach(f => tone(c, out, { type: 'triangle', f0: f, start: t + 0.72, dur: 1.05, peak: 0.13 }));
        tone(c, out, { type: 'sine', f0: 110, f1: 44, start: t + 0.72, dur: 0.4, peak: 0.45 });
        noise(c, out, { start: t + 0.72, dur: 0.9, peak: 0.1, f0: 4000, f1: 9000, filterType: 'highpass' });
      }
    });
  }

  function synthWin(vol) {
    withOutput(vol, (c, out, t) => {
      const notes = [
        [392.0, 0, 0.16], [523.25, 0.11, 0.16], [659.25, 0.22, 0.16], [783.99, 0.33, 0.16], [1046.5, 0.46, 0.85],
      ];
      notes.forEach(([f, dt, dur], idx) => {
        tone(c, out, { type: 'triangle', f0: f, start: t + dt, dur, peak: 0.27 });
        tone(c, out, { type: 'square', f0: f, start: t + dt, dur: dur * 0.85, peak: 0.05 });
        if (idx === notes.length - 1) {
          [523.25, 659.25, 783.99, 1046.5].forEach(f2 => tone(c, out, { type: 'triangle', f0: f2, start: t + dt, dur: 0.95, peak: 0.1 }));
        }
      });
      noise(c, out, { start: t + 0.44, dur: 0.8, peak: 0.1, f0: 3000, f1: 9000, filterType: 'highpass' });
      [1568, 2093, 2637].forEach((f, i) => tone(c, out, { type: 'sine', f0: f, start: t + 0.6 + i * 0.08, dur: 0.35, peak: 0.055 }));
    });
  }

  function synthTest(vol) {
    withOutput(vol, (c, out, t) => {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
        tone(c, out, { type: 'triangle', f0: f, start: t + i * 0.12, dur: 0.36, peak: 0.22 });
        tone(c, out, { type: 'sine', f0: f * 2, start: t + i * 0.12, dur: 0.22, peak: 0.05 });
      });
      tone(c, out, { type: 'sine', f0: 130.81, f1: 65.41, start: t, dur: 0.75, peak: 0.28 });
    });
  }

  // ── Lecture de fichiers (alertes personnalisées) ──────────────────────────
  function playFile(src, vol, fallback) {
    try {
      const a = new Audio();
      a.preload = 'auto';
      a.volume = clamp01(vol);
      a.src = src;
      playing.add(a);
      const cleanup = () => { playing.delete(a); };
      a.addEventListener('ended', cleanup, { once: true });
      a.addEventListener('error', () => { cleanup(); if (typeof fallback === 'function') fallback(); }, { once: true });
      const p = a.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          cleanup();
          const name = (err && err.name) || '';
          if (name === 'NotAllowedError') {
            pendingUnlocks.push(() => playFile(src, vol, fallback));
            unlock();
          } else if (typeof fallback === 'function') {
            fallback();
          }
        });
      }
    } catch {
      if (typeof fallback === 'function') fallback();
    }
  }

  const LiveAudio = {
    unlock,
    onChange,
    getState,
    setMix,
    /** Compatibilité : ancien nom pour setMix. */
    configure(next) { setMix(next); },

    /** kind: 'gift' | 'win' — soundsCfg = state.sounds ({master, alerts, tiers:[{src,volume}], win:{src,volume}}) */
    play(kind, tier, soundsCfg) {
      const master = soundsCfg && typeof soundsCfg.master === 'number' ? soundsCfg.master : mix.master;
      const alerts = soundsCfg && typeof soundsCfg.alerts === 'number' ? soundsCfg.alerts : mix.alerts;
      const gate = clamp01(master) * clamp01(alerts);
      if (!(gate > 0)) return;
      let cfg;
      if (kind === 'win') cfg = (soundsCfg && soundsCfg.win) || { src: null, volume: 0.9 };
      else cfg = (soundsCfg && soundsCfg.tiers && soundsCfg.tiers[tier]) || { src: null, volume: 0.85 };
      const vol = clamp01((cfg.volume == null ? 0.85 : cfg.volume) * gate);
      if (vol <= 0) return;
      if (cfg.src) {
        const t = kind === 'win' ? 0 : Number(tier) || 0;
        playFile(cfg.src, vol, () => {
          if (kind === 'win') synthWin(vol); else synthTier(t, vol);
        });
      } else if (kind === 'win') {
        synthWin(vol);
      } else {
        synthTier(Number(tier) || 0, vol);
      }
    },

    /** Petit air de test (toujours disponible, même sans playlist). */
    testMelody() {
      const vol = clamp01(0.55 * mix.master);
      if (!(vol > 0)) return;
      synthTest(vol);
    },

    /** Annonce vocale française (voix du navigateur). */
    speak(text, opts) {
      const synth = window.speechSynthesis;
      const Utter = window.SpeechSynthesisUtterance;
      if (!synth || typeof Utter !== 'function') return false;
      const name = String(text || '').trim();
      if (!name) return false;
      const o = opts && typeof opts === 'object' ? opts : {};
      const vol = clamp01((o.volume == null ? 1 : Number(o.volume)) * mix.master * mix.voice);
      if (!(vol > 0)) return false;
      try {
        let voice = null;
        try {
          const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
          if (voices && voices.length) {
            voice = voices.find(v => /^fr[-_]FR$/i.test(v.lang || ''))
              || voices.find(v => /^fr[-_]/i.test(v.lang || ''))
              || voices.find(v => /^fr/i.test(v.lang || ''))
              || null;
          }
        } catch { /* ignore */ }
        const utterance = new Utter(name);
        utterance.lang = (voice && voice.lang) || 'fr-FR';
        if (voice) utterance.voice = voice;
        utterance.volume = vol;
        utterance.rate = o.rate == null ? 0.98 : Number(o.rate);
        utterance.pitch = o.pitch == null ? 1.04 : Number(o.pitch);
        try { synth.cancel(); } catch { /* ignore */ }
        synth.speak(utterance);
        return true;
      } catch {
        return false;
      }
    },

    // ── Musique de fond intégrée (synthèse, aucune connexion requise) ───────
    startBuiltinMusic(volume) {
      const c = getCtx();
      if (!c) return false;
      if (builtinState.stop) { try { builtinState.stop(); } catch { /* ignore */ } }
      if (!musicBus) return false;
      musicGain = c.createGain();
      musicGain.gain.value = clamp01(volume == null ? 0.4 : volume);
      musicGain.connect(musicBus);

      const bpm = 82;
      const beat = 60 / bpm;
      const stepDur = beat / 2; // croches
      const chords = [
        [57, 60, 64, 67], // Am7
        [53, 57, 60, 64], // Fmaj7
        [48, 52, 55, 59], // Cmaj7
        [55, 59, 62, 64], // G6
      ];
      const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
      const arpPattern = [0, 1, 2, 3, 2, 1, 2, 3];
      let step = 0;
      let nextTime = c.currentTime + 0.08;
      let timer = null;
      let stopped = false;

      const scheduleStep = (t, idx) => {
        const bar = Math.floor(idx / 8) % chords.length;
        const sub = idx % 8;
        const chord = chords[bar];
        // Nappe : accord doux au début de chaque mesure.
        if (sub === 0) {
          chord.forEach((m, i) => {
            tone(c, musicGain, {
              type: i % 2 ? 'sine' : 'triangle', f0: mtof(m), start: t,
              dur: beat * 4.2, peak: 0.028, attack: 0.6,
            });
          });
        }
        // Basse : temps 1 et 3.
        if (sub === 0 || sub === 4) {
          tone(c, musicGain, {
            type: 'sine', f0: mtof(chord[0] - 12), start: t,
            dur: beat * 1.25, peak: 0.16, attack: 0.02,
          });
        }
        // Arpège cristallin.
        const note = chord[arpPattern[sub] % chord.length] + 12;
        tone(c, musicGain, {
          type: 'triangle', f0: mtof(note), start: t + 0.01,
          dur: stepDur * 1.6, peak: 0.055, attack: 0.01,
        });
        // Percussions légères.
        if (sub === 0 || sub === 4) {
          tone(c, musicGain, { type: 'sine', f0: 110, f1: 42, start: t, dur: 0.24, peak: 0.3 });
        }
        if (sub === 2 || sub === 6) {
          noise(c, musicGain, { start: t, dur: 0.14, peak: 0.05, f0: 1800, f1: 4200, filterType: 'bandpass', q: 0.9 });
        }
        if (sub % 2 === 1) {
          noise(c, musicGain, { start: t, dur: 0.045, peak: 0.025, f0: 7000, f1: 9000, filterType: 'highpass' });
        }
      };

      const tick = () => {
        if (stopped || !ctx) return;
        const now = ctx.currentTime;
        while (nextTime < now + 0.22) {
          scheduleStep(nextTime, step);
          step += 1;
          nextTime += stepDur;
        }
      };
      tick();
      timer = setInterval(tick, 80);
      builtinState.active = true;
      builtinState.stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (musicGain && ctx) {
          try { musicGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08); } catch { /* ignore */ }
        }
        const g = musicGain;
        musicGain = null;
        setTimeout(() => { try { if (g) g.disconnect(); } catch { /* ignore */ } }, 500);
        builtinState.active = false;
        builtinState.stop = null;
        builtinState.volume = 0;
      };
      builtinState.volume = clamp01(volume == null ? 0.4 : volume);
      return true;
    },

    stopBuiltinMusic() {
      if (builtinState.stop) {
        try { builtinState.stop(); } catch { /* ignore */ }
      }
    },

    setBuiltinMusicVolume(volume) {
      builtinState.volume = clamp01(volume == null ? 0.4 : volume);
      if (musicGain && ctx) {
        try { musicGain.gain.setTargetAtTime(builtinState.volume, ctx.currentTime, 0.04); } catch { /* ignore */ }
      }
    },

    isBuiltinMusicPlaying() { return !!builtinState.active; },
  };

  const builtinState = { active: false, stop: null, volume: 0 };

  window.LiveAudio = LiveAudio;

  // Tentative de démarrage automatique dès le chargement : dans une source
  // « Lien » de TikTok LIVE Studio / OBS (autoplay autorisé), le contexte
  // AudioContext passe en `running` sans aucun clic et la pilule « Activer le
  // son » reste masquée. Dans un navigateur strict, la tentative échoue
  // proprement (contexte suspendu) et la pilule s'affiche pour un clic.
  autoUnlockAttempt();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoUnlockAttempt, { once: true });
  }
  window.addEventListener('load', autoUnlockAttempt, { once: true });
  window.addEventListener('pageshow', autoUnlockAttempt);
})();
