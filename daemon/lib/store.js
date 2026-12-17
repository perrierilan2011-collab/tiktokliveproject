'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { clamp, safeJsonParse } = require('./util');
const { KEYS } = require('./redis-keys');
const blobstore = require('./blobstore');

// Sur Vercel, le dossier du projet est en lecture seule : on utilise /tmp pour
// les fichiers temporaires (cache logos, réglages locaux). La persistance réelle
// sur Vercel passe par Redis (dtl:settings, dtl:custom-logos, dtl:leaderboards).
const IS_SERVERLESS = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_REGION);
// En local, le dossier data/ est à la racine du projet (daemon/lib/ → ../..).
const DATA_DIR = process.env.DATA_DIR || (IS_SERVERLESS
  ? path.join(os.tmpdir(), 'dtl-data')
  : path.join(__dirname, '..', '..', 'data'));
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
  boostPerDiamond: 0.25,
  startPixel: 40,
  showChat: true,
  showGiftBoard: true,
  showGuessBoard: true,
  background: 'gradient',
  masterVolume: 0.85,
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

function sanitizeSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_SETTINGS;
  const soundsIn = s.sounds && typeof s.sounds === 'object' ? s.sounds : {};
  const tiersIn = Array.isArray(soundsIn.tiers) ? soundsIn.tiers : [];
  const tt = s.tiktok && typeof s.tiktok === 'object' ? s.tiktok : {};
  return {
    roundDuration: clamp(s.roundDuration == null ? d.roundDuration : s.roundDuration, 15, 600),
    nextDelay: clamp(s.nextDelay == null ? d.nextDelay : s.nextDelay, 2, 60),
    autoNext: s.autoNext == null ? d.autoNext : !!s.autoNext,
    boostPerDiamond: clamp(s.boostPerDiamond == null ? d.boostPerDiamond : s.boostPerDiamond, 0, 5),
    startPixel: Math.round(clamp(s.startPixel == null ? d.startPixel : s.startPixel, 8, 90)),
    showChat: s.showChat == null ? d.showChat : !!s.showChat,
    showGiftBoard: s.showGiftBoard == null ? d.showGiftBoard : !!s.showGiftBoard,
    showGuessBoard: s.showGuessBoard == null ? d.showGuessBoard : !!s.showGuessBoard,
    background: s.background === 'transparent' ? 'transparent' : 'gradient',
    masterVolume: clamp(s.masterVolume == null ? d.masterVolume : s.masterVolume, 0, 1),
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
    username: typeof s.username === 'string' ? s.username.trim() : '',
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

module.exports = { store, Store, DIRS, FILES, DATA_DIR, DEFAULT_SETTINGS, sanitizeSettings };
