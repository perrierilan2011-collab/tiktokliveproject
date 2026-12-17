/* Lecteur audio + sons synthétisés (aucun fichier requis) — partagé overlay / studio. */
(function () {
  'use strict';

  let audioCtx = null;
  const playing = new Set();

  function getCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { audioCtx = new AC(); } catch { return null; }
    }
    if (audioCtx.state === 'suspended') {
      try { audioCtx.resume(); } catch { /* ignore */ }
    }
    return audioCtx;
  }

  function unlock() {
    const c = getCtx();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  }
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });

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

  function withOutput(vol, fn) {
    const c = getCtx();
    if (!c) return;
    try { if (c.state === 'suspended') c.resume(); } catch { /* ignore */ }
    const out = c.createGain();
    out.gain.value = Math.max(0, Math.min(1, vol));
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 14;
    comp.ratio.value = 5;
    comp.attack.value = 0.003;
    comp.release.value = 0.18;
    out.connect(comp);
    comp.connect(c.destination);
    try { fn(c, out, c.currentTime + 0.02); } catch (err) { console.warn('[audio]', err); }
  }

  function synthTier(tier, vol) {
    withOutput(vol, (c, out, t) => {
      if (tier === 0) {
        // petit cadeau : petit "pop" cristallin
        tone(c, out, { type: 'sine', f0: 880, f1: 1320, start: t, dur: 0.09, peak: 0.35 });
        tone(c, out, { type: 'sine', f0: 1320, f1: 1760, start: t + 0.07, dur: 0.18, peak: 0.3 });
        tone(c, out, { type: 'triangle', f0: 2637, start: t + 0.07, dur: 0.16, peak: 0.06 });
      } else if (tier === 1) {
        // cadeau moyen : arpège montant
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => {
          tone(c, out, { type: 'triangle', f0: f, start: t + i * 0.075, dur: i === 3 ? 0.5 : 0.24, peak: 0.26 });
          tone(c, out, { type: 'sine', f0: f * 2, start: t + i * 0.075, dur: 0.18, peak: 0.06 });
        });
        noise(c, out, { start: t, dur: 0.35, peak: 0.05, f0: 2000, f1: 7000, filterType: 'highpass' });
      } else if (tier === 2) {
        // gros cadeau : whoosh + accord + sub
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
        // cadeau légendaire : fanfare épique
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
      // petite fanfare de victoire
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

  function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }

  function playFile(src, vol, fallback) {
    try {
      const a = new Audio();
      a.preload = 'auto';
      a.volume = clamp01(vol);
      a.src = src;
      playing.add(a);
      const cleanup = () => { playing.delete(a); };
      a.addEventListener('ended', cleanup, { once: true });
      a.addEventListener('error', () => { cleanup(); fallback(); }, { once: true });
      const p = a.play();
      if (p && p.catch) {
        p.catch(() => { cleanup(); /* autoplay bloqué ou source indisponible */ });
      }
    } catch {
      fallback();
    }
  }

  const LiveAudio = {
    unlock,
    /** kind: 'gift' | 'win' — soundsCfg = state.sounds ({master, tiers:[{src,volume}], win:{src,volume}}) */
    play(kind, tier, soundsCfg) {
      const master = soundsCfg && typeof soundsCfg.master === 'number' ? soundsCfg.master : 0.85;
      if (master <= 0) return;
      let cfg;
      if (kind === 'win') cfg = (soundsCfg && soundsCfg.win) || { src: null, volume: 0.9 };
      else cfg = (soundsCfg && soundsCfg.tiers && soundsCfg.tiers[tier]) || { src: null, volume: 0.85 };
      const vol = clamp01((cfg.volume == null ? 0.85 : cfg.volume) * master);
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
  };

  window.LiveAudio = LiveAudio;
})();
