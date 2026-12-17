'use strict';

const fs = require('fs');
const path = require('path');
const { clamp, safeJsonParse } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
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
    this.settings = sanitizeSettings(readJson(FILES.settings, DEFAULT_SETTINGS));
    const custom = readJson(FILES.customLogos, []);
    this.customLogos = Array.isArray(custom) ? custom.filter(l => l && l.id && l.name) : [];
    const boards = readJson(FILES.leaderboards, null);
    this.leaderboards = boards && typeof boards === 'object' ? boards : null;
  }

  saveSettings() {
    this.settings = sanitizeSettings(this.settings);
    writeJson(FILES.settings, this.settings);
    return this.settings;
  }

  saveCustomLogos() {
    writeJson(FILES.customLogos, this.customLogos);
  }

  loadLeaderboards() {
    return this.leaderboards;
  }

  saveLeaderboards(data) {
    this.leaderboards = data;
    writeJson(FILES.leaderboards, data);
  }
}

const store = new Store();

module.exports = { store, DIRS, FILES, DEFAULT_SETTINGS, sanitizeSettings };
