'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { clamp, safeJsonParse } = require('./util');
const { KEYS } = require('./redis-keys');
const blobstore = require('./blobstore');
const { clampBlur, blurFromLegacyPixel } = require('./pixel');
const { sanitizeUsername } = require('./usernames');

const LAYOUT_BLOCKS = ['header', 'title', 'logo', 'winner', 'progress', 'nowPlaying', 'giftBoard', 'guessBoard', 'chat'];
const LAYOUT_DEFAULTS = Object.freeze({
  header: { x: 0, y: 0, scale: 1, visible: true },
  title: { x: 0, y: 0, scale: 1, visible: true },
  logo: { x: 0, y: 0, scale: 1, visible: true },
  winner: { x: 0, y: 0, scale: 1, visible: true },
  progress: { x: 0, y: 0, scale: 1, visible: true },
  nowPlaying: { x: 0, y: 0, scale: 1, visible: true },
  giftBoard: { x: 0, y: 0, scale: 1, visible: true },
  guessBoard: { x: 0, y: 0, scale: 1, visible: true },
  chat: { x: 0, y: 0, scale: 1, visible: true },
});

function sanitizeLayout(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const id of LAYOUT_BLOCKS) {
    const def = LAYOUT_DEFAULTS[id];
    const b = src[id] && typeof src[id] === 'object' ? src[id] : {};
    out[id] = {
      x: Math.round(clamp(b.x == null ? def.x : b.x, -1080, 1080)),
      y: Math.round(clamp(b.y == null ? def.y : b.y, -1920, 1920)),
      scale: Math.round(clamp(b.scale == null ? def.scale : b.scale, 0.4, 2) * 100) / 100,
      visible: b.visible == null ? def.visible : !!b.visible,
    };
  }
  return out;
}

// Sur Vercel, le dossier du projet est en lecture seule : on utilise /tmp pour
// les fichiers (cache logos, réglages, classements, uploads). /tmp est propre à
// l'instance de fonction et éphémère (perdu si Vercel redémarre l'instance).
const IS_SERVERLESS = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_REGION);
// En local, le dossier data/ est à la racine du projet (lib/ → ..).
const DATA_DIR = process.env.DATA_DIR || (IS_SERVERLESS
  ? path.join(os.tmpdir(), 'dtl-data')
  : path.join(__dirname, '..', 'data'));
const DIRS = {
  data: DATA_DIR,
  sounds: path.join(DATA_DIR, 'sounds'),
  uploads: path.join(DATA_DIR, 'uploads'),
  cache: path.join(DATA_DIR, 'cache'),
  logosCache: path.join(DATA_DIR, 'cache', 'logos'),
};

for (const dir of Object.values(DIRS)) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
}

blobstore.configure({ uploads: DIRS.uploads, sounds: DIRS.sounds });

const FILES = {
  settings: path.join(DATA_DIR, 'settings.json'),
  customLogos: path.join(DATA_DIR, 'custom-logos.json'),
  leaderboards: path.join(DATA_DIR, 'leaderboards.json'),
};

const DEFAULT_SETTINGS = {
  roundDuration: 75,
  nextDelay: 6,
  autoNext: true,
  guessBoardSize: 10,
  startBlur: 50,
  showChat: true,
  showGiftBoard: true,
  showGuessBoard: true,
  background: 'gradient',
  masterVolume: 0.85,
  alertsVolume: 1,
  voiceVolume: 1,
  layout: LAYOUT_DEFAULTS,
  layoutUpdatedAt: 0,
  music: { url: '', volume: 0.4, enabled: true, requestDiamonds: 50, skipSeq: 0, playSeq: 0, fallbackBuiltin: true },
  sounds: {
    tiers: [
      { label: 'Petit cadeau', url: '', file: '', volume: 0.8 },
      { label: 'Cadeau moyen', url: '', file: '', volume: 0.85 },
      { label: 'Gros cadeau', url: '', file: '', volume: 0.9 },
      { label: 'Cadeau légendaire', url: '', file: '', volume: 1 },
    ],
    win: { url: '', file: '', volume: 0.9 },
  },
  tiktok: { apiKey: '', sessionId: '', ttTargetIdc: '', autoReconnect: true },
  username: '',
};

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = safeJsonParse(raw, null);
    return data == null ? fallback : data;
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  try {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn('[store] écriture impossible', file, err.message);
  }
}

function sanitizeSoundTarget(t) {
  const src = t && typeof t === 'object' ? t : {};
  return {
    url: typeof src.url === 'string' ? src.url : '',
    file: typeof src.file === 'string' ? src.file : '',
    volume: clamp(src.volume == null ? 0.85 : src.volume, 0, 1),
  };
}

const MUSIC_MAX_URLS = 40;
const MUSIC_MAX_CHARS = 6000;

/** Réglages de la musique de fond : lien(s) de playlist, volume et activation. */
function sanitizeMusic(input) {
  const m = input && typeof input === 'object' ? input : {};
  const raw = typeof m.url === 'string' ? m.url : '';
  const lines = raw
    .split(/\r?\n/)
    .map(l => l.replace(/[\u0000-\u001f\u007f]/g, '').trim())
    .filter(Boolean)
    .slice(0, MUSIC_MAX_URLS);
  let url = lines.join('\n');
  if (url.length > MUSIC_MAX_CHARS) url = url.slice(0, MUSIC_MAX_CHARS);
  return {
    url,
    volume: Math.round(clamp(m.volume == null ? 0.4 : m.volume, 0, 1) * 100) / 100,
    enabled: m.enabled == null ? true : !!m.enabled,
    // Nombre de pièces (diamants) d'un cadeau pour que le prochain message du
    // viewer choisisse la musique. 0 = désactivé.
    requestDiamonds: Math.round(clamp(m.requestDiamonds == null ? 50 : m.requestDiamonds, 0, 1000000)),
    // Compteur incrémenté par le studio pour passer à la musique suivante.
    skipSeq: Number.isFinite(Number(m.skipSeq)) ? Math.max(0, Math.round(Number(m.skipSeq))) : 0,
    // Compteur incrémenté par « Lancer la musique » : l'overlay relance la
    // lecture (ou la reprend) dès qu'il voit ce compteur augmenter.
    playSeq: Number.isFinite(Number(m.playSeq)) ? Math.max(0, Math.round(Number(m.playSeq))) : 0,
    // Si le lien (YouTube/Deezer/audio) échoue, lance la musique intégrée.
    fallbackBuiltin: m.fallbackBuiltin == null ? true : !!m.fallbackBuiltin,
  };
}

function sanitizeSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_SETTINGS;
  const soundsIn = s.sounds && typeof s.sounds === 'object' ? s.sounds : {};
  const tiersIn = Array.isArray(soundsIn.tiers) ? soundsIn.tiers : [];
  const tt = s.tiktok && typeof s.tiktok === 'object' ? s.tiktok : {};
  const startBlurRaw = s.startBlur != null
    ? s.startBlur
    : (s.startPixel != null ? blurFromLegacyPixel(s.startPixel) : d.startBlur);
  const layoutSrc = s.layout && typeof s.layout === 'object' ? s.layout : {};
  const layout = sanitizeLayout(layoutSrc);
  // Migration : les anciens réglages showChat / showGiftBoard / showGuessBoard
  // pilotent la visibilité des blocs quand la mise en page n'a pas encore été enregistrée.
  const legacyVisibility = { giftBoard: s.showGiftBoard, guessBoard: s.showGuessBoard, chat: s.showChat };
  for (const [blockId, legacyVal] of Object.entries(legacyVisibility)) {
    const entry = layoutSrc[blockId];
    if (legacyVal != null && (!entry || typeof entry !== 'object' || entry.visible == null)) {
      layout[blockId].visible = !!legacyVal;
    }
  }
  return {
    roundDuration: clamp(s.roundDuration == null ? d.roundDuration : s.roundDuration, 15, 600),
    nextDelay: clamp(s.nextDelay == null ? d.nextDelay : s.nextDelay, 2, 60),
    autoNext: s.autoNext == null ? d.autoNext : !!s.autoNext,
    guessBoardSize: Math.round(clamp(s.guessBoardSize == null ? d.guessBoardSize : s.guessBoardSize, 1, 10)),
    startBlur: Math.round(clampBlur(startBlurRaw)),
    showChat: layout.chat.visible,
    showGiftBoard: layout.giftBoard.visible,
    showGuessBoard: layout.guessBoard.visible,
    background: s.background === 'transparent' ? 'transparent' : 'gradient',
    masterVolume: clamp(s.masterVolume == null ? d.masterVolume : s.masterVolume, 0, 1),
    alertsVolume: clamp(s.alertsVolume == null ? d.alertsVolume : s.alertsVolume, 0, 1),
    voiceVolume: clamp(s.voiceVolume == null ? d.voiceVolume : s.voiceVolume, 0, 1),
    layout,
    layoutUpdatedAt: Number.isFinite(Number(s.layoutUpdatedAt)) ? Math.max(0, Math.round(Number(s.layoutUpdatedAt))) : d.layoutUpdatedAt,
    music: sanitizeMusic(s.music != null ? s.music : d.music),
    sounds: {
      tiers: d.sounds.tiers.map((def, i) => {
        const t = sanitizeSoundTarget(tiersIn[i]);
        return { label: def.label, ...t };
      }),
      win: sanitizeSoundTarget(soundsIn.win),
    },
    tiktok: {
      apiKey: typeof tt.apiKey === 'string' ? tt.apiKey.trim() : '',
      sessionId: typeof tt.sessionId === 'string' ? tt.sessionId.trim() : '',
      ttTargetIdc: typeof tt.ttTargetIdc === 'string' ? tt.ttTargetIdc.trim() : '',
      autoReconnect: tt.autoReconnect == null ? true : !!tt.autoReconnect,
    },
    username: typeof s.username === 'string' ? sanitizeUsername(s.username) : '',
  };
}

class Store {
  constructor() {
    this.redis = null;
    this._persistChain = Promise.resolve();
    this.settings = sanitizeSettings(readJson(FILES.settings, DEFAULT_SETTINGS));
    const custom = readJson(FILES.customLogos, []);
    this.customLogos = Array.isArray(custom) ? custom.filter(l => l && l.id && l.name) : [];
    const boards = readJson(FILES.leaderboards, null);
    this.leaderboards = boards && typeof boards === 'object' ? boards : null;
  }

  /**
   * Branché sur Redis (daemon Vercel) : recharge réglages, logos perso et
   * classements depuis Redis puis persiste chaque sauvegarde dans Redis.
   */
  async attachRedis(redis) {
    this.redis = redis;
    try {
      const [rawSettings, rawCustom, rawBoards] = await Promise.all([
        redis.get(KEYS.settings),
        redis.get(KEYS.customLogos),
        redis.get(KEYS.leaderboards),
      ]);
      if (rawSettings) {
        const parsed = safeJsonParse(rawSettings, null);
        if (parsed && typeof parsed === 'object') this.settings = sanitizeSettings(parsed);
      }
      if (rawCustom) {
        const parsed = safeJsonParse(rawCustom, null);
        if (Array.isArray(parsed)) this.customLogos = parsed.filter(l => l && l.id && l.name);
      }
      if (rawBoards) {
        const parsed = safeJsonParse(rawBoards, null);
        if (parsed && typeof parsed === 'object') this.leaderboards = parsed;
      }
    } catch (err) {
      console.warn('[store] chargement Redis impossible :', (err && err.message) || err);
    }
    return this;
  }

  _persist(key, value) {
    if (!this.redis) return this._persistChain;
    const payload = JSON.stringify(value);
    this._persistChain = this._persistChain
      .then(() => this.redis.set(key, payload))
      .catch(err => { console.warn('[store] sauvegarde Redis impossible :', (err && err.message) || err); });
    return this._persistChain;
  }

  saveSettings() {
    this.settings = sanitizeSettings(this.settings);
    writeJson(FILES.settings, this.settings);
    this._persist(KEYS.settings, this.settings);
    return this.settings;
  }

  saveCustomLogos() {
    writeJson(FILES.customLogos, this.customLogos);
    this._persist(KEYS.customLogos, this.customLogos);
  }

  loadLeaderboards() {
    return this.leaderboards;
  }

  saveLeaderboards(data) {
    this.leaderboards = data;
    writeJson(FILES.leaderboards, data);
    this._persist(KEYS.leaderboards, data);
  }

  /** Attend la fin des écritures Redis en cours (arrêt propre du daemon). */
  flush() {
    return this._persistChain;
  }
}

const store = new Store();

module.exports = {
  store, Store, DIRS, FILES, DATA_DIR, DEFAULT_SETTINGS, sanitizeSettings,
  LAYOUT_BLOCKS, LAYOUT_DEFAULTS, sanitizeLayout, sanitizeMusic,
};
