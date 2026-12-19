'use strict';

// Construction de l'état envoyé aux clients (identique en local et sur Vercel)
// et rafraîchissement de la progression à partir de l'horloge du moteur.

const sounds = require('./sounds');
const { blockFromBlur } = require('./pixel');
const { sanitizeLayout, sanitizeMusic } = require('./store');

function progressFromClock(clock, phase, now = Date.now()) {
  if (!clock) return 0;
  if (phase === 'revealed') return 1;
  const dur = Math.max(1000, Number(clock.roundDurationMs) || 75000);
  const elapsed = clock.paused ? 0 : Math.max(0, now - (Number(clock.anchorAt) || 0));
  const p = (Number(clock.progressBase) || 0) + elapsed / dur;
  return Math.min(1, Math.max(0, p));
}

function blockFromClock(clock, phase, progress) {
  if (phase === 'revealed' || progress >= 0.999) return 1;
  const c = clock || {};
  const start = Number.isFinite(Number(c.startBlock))
    ? Math.max(1, Number(c.startBlock))
    : blockFromBlur(c.startBlur);
  return Math.max(1, 1 + Math.round((start - 1) * (1 - progress)));
}

/** Recalcule progress / block / serverNow au moment de l'envoi au client. */
function refreshStateForSend(state, now = Date.now()) {
  if (!state || typeof state !== 'object') return state;
  const clock = state.clock;
  if (clock && state.current) {
    const p = progressFromClock(clock, state.phase, now);
    return {
      ...state,
      progress: Math.round(p * 1000) / 1000,
      block: blockFromClock(clock, state.phase, p),
      serverNow: now,
    };
  }
  return { ...state, serverNow: now };
}

function buildState({ role = 'overlay', game, store, tiktok, logos, events = [] }) {
  const settings = store.settings;
  const state = {
    role,
    ...game.getGameState(role),
    events: Array.isArray(events) ? events : [],
    settings: {
      roundDuration: settings.roundDuration,
      nextDelay: settings.nextDelay,
      autoNext: settings.autoNext,
      guessBoardSize: settings.guessBoardSize,
      startBlur: settings.startBlur,
      layout: sanitizeLayout(settings.layout),
      layoutUpdatedAt: Number(settings.layoutUpdatedAt) || 0,
      showChat: settings.showChat,
      showGiftBoard: settings.showGiftBoard,
      showGuessBoard: settings.showGuessBoard,
      background: settings.background,
      masterVolume: settings.masterVolume,
      alertsVolume: settings.alertsVolume,
      voiceVolume: settings.voiceVolume,
      music: sanitizeMusic(settings.music),
      username: settings.username,
      tiktokAutoReconnect: settings.tiktok.autoReconnect,
    },
    sounds: sounds.buildResolvedSounds(settings),
    tiktok: tiktok.snapshot(),
    logoStats: logos.stats(),
  };
  if (role === 'control') {
    state.soundConfig = settings.sounds;
    state.tiktokAdvanced = {
      apiKey: settings.tiktok.apiKey,
      sessionId: settings.tiktok.sessionId,
      ttTargetIdc: settings.tiktok.ttTargetIdc,
    };
    state.customLogos = store.customLogos;
    state.tierRanges = sounds.TIER_RANGES;
  }
  return state;
}

module.exports = { buildState, refreshStateForSend, progressFromClock, blockFromClock };
