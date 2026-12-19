'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { store, DIRS, sanitizeSettings, DEFAULT_SETTINGS, LAYOUT_BLOCKS } = require('./lib/store');
const blobstore = require('./lib/blobstore');
const logos = require('./lib/logos');
const sounds = require('./lib/sounds');
const { sanitizeUsername } = require('./lib/usernames');
const { EventLog } = require('./lib/event-log');
const { buildState } = require('./lib/state');
const { Game } = require('./lib/game');
const deezer = require('./lib/deezer');
const youtube = require('./lib/youtube');

// Un seul processus Node sert tout : pages, API, WebSocket, moteur du jeu et
// connexion TikTok réelle. C'est vrai en local, sur Render/Docker et sur Vercel
// (une seule fonction Express+WebSocket, sans Redis ni stockage externe).
// Sur Vercel, l'état vit dans la mémoire de l'instance de fonction (et /tmp).
const ON_VERCEL = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_REGION);
// Identifiant de l'instance de fonction (mémoire isolée par instance sur Vercel).
const INSTANCE_ID = crypto.randomBytes(4).toString('hex');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
// Les pages HTML vivent dans views/ : le preset Express de Vercel inclut
// automatiquement views/**/* dans la fonction serverless, ce qui évite les
// pages 404 après déploiement.
const VIEWS_DIR = path.join(__dirname, 'views');

// En Vercel, le corps des requêtes est limité à 4,5 Mo par la plateforme.
const MAX_UPLOAD_BYTES = (ON_VERCEL ? 4 : 8) * 1024 * 1024;
const MAX_UPLOAD_MB = ON_VERCEL ? 4 : 8;

const app = express();
const server = http.createServer(app);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
// Jamais de cache CDN/navigateur sur les API dynamiques (surtout sur Vercel).
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // Plusieurs instances Vercel peuvent traiter les requêtes en parallèle avec
  // une mémoire isolée : chaque client transporte le dernier snapshot connu
  // (corps JSON `_sync` ou paramètre `_sync`) pour que l'instance se mette à
  // jour avant de traiter la requête.
  try {
    if (req.method !== 'GET' && req.body && typeof req.body === 'object' && req.body._sync !== undefined) {
      applyIncomingSnapshot(req.body._sync);
    } else if (req.query && req.query._sync !== undefined) {
      applyIncomingSnapshot(req.query._sync);
    }
  } catch (err) {
    console.warn('[sync] requête:', (err && err.message) || err);
  }
  // Les réponses aux mutations renvoient aussi le snapshot à jour : le client
  // le propagera immédiatement vers les autres instances.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origJson = res.json.bind(res);
    res.json = (body) => {
      let out = body;
      if (out && typeof out === 'object' && !Array.isArray(out) && !out.sync) {
        try {
          out = { ...out, sync: buildSyncSnapshot(roleOfReq(req)), rev: game.rev };
        } catch { /* ignore */ }
      }
      return origJson(out);
    };
  }
  next();
});

// ── Uploads (mémoire, 8 Mo max en local / 4 Mo max sur Vercel) ─────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

// ── Moteur de jeu + TikTok ─────────────────────────────────────────────────
const { TikTokManager } = require('./lib/tiktok');
const game = new Game({ logos, store });
const tiktok = new TikTokManager();
const eventLog = new EventLog({ maxAgeMs: 30000, maxItems: 40 });

// WebSocket temps réel en local / Render / Docker. Sur Vercel, on exporte
// directement l'application Express (handler (req, res) officiellement
// supporté) et les clients utilisent le polling /api/state : c'est plus
// fiable que le proxy http.Server et cela garde le site 100 % fonctionnel.
const wss = ON_VERCEL ? null : new WebSocketServer({ server, path: '/ws' });

function localBuildState(role) {
  return {
    ...buildState({ role, game, store, tiktok, logos, events: eventLog.recent() }),
    rev: game.rev,
  };
}

// ── Synchronisation multi-instances (snapshot porté par les clients) ────────
function roleOfReq(req) {
  let r = '';
  try {
    r = (req.query && req.query.role)
      || (req.body && typeof req.body === 'object' ? req.body.role : '')
      || (typeof req.get === 'function' ? req.get('x-dtl-role') : '')
      || '';
  } catch { r = ''; }
  return r === 'control' ? 'control' : 'overlay';
}

function buildSyncSnapshot(role = 'overlay') {
  const snap = {
    ...game.exportSnapshot(),
    role,
    settings: publicSettings(store.settings),
    soundsConfig: store.settings.sounds,
    customLogos: store.customLogos,
    events: eventLog.recent(),
  };
  if (role === 'control') {
    snap.tiktokAdvanced = {
      apiKey: store.settings.tiktok.apiKey,
      sessionId: store.settings.tiktok.sessionId,
      ttTargetIdc: store.settings.tiktok.ttTargetIdc,
    };
  }
  return snap;
}

function applySnapshotSettings(snap) {
  if (!snap || typeof snap !== 'object') return;
  const next = JSON.parse(JSON.stringify(store.settings));
  const pub = snap.settings && typeof snap.settings === 'object' ? snap.settings : null;
  if (pub) {
    for (const k of ['roundDuration', 'nextDelay', 'autoNext', 'guessBoardSize', 'startBlur', 'background', 'masterVolume', 'alertsVolume', 'voiceVolume']) {
      if (pub[k] !== undefined) next[k] = pub[k];
    }
    if (pub.username !== undefined) next.username = pub.username;
    if (pub.tiktokAutoReconnect !== undefined) {
      next.tiktok = next.tiktok && typeof next.tiktok === 'object' ? next.tiktok : {};
      next.tiktok.autoReconnect = pub.tiktokAutoReconnect !== false;
    }
    if (pub.layout && typeof pub.layout === 'object') next.layout = pub.layout;
    if (pub.layoutUpdatedAt !== undefined) next.layoutUpdatedAt = pub.layoutUpdatedAt;
    if (pub.music && typeof pub.music === 'object') {
      next.music = next.music && typeof next.music === 'object' ? next.music : {};
      for (const k of ['url', 'volume', 'enabled', 'requestDiamonds', 'skipSeq', 'playSeq', 'fallbackBuiltin']) {
        if (pub.music[k] !== undefined) next.music[k] = pub.music[k];
      }
    }
  }
  if (snap.soundsConfig && typeof snap.soundsConfig === 'object') {
    next.sounds = snap.soundsConfig;
  }
  if (snap.role === 'control' && snap.tiktokAdvanced && typeof snap.tiktokAdvanced === 'object') {
    next.tiktok = next.tiktok && typeof next.tiktok === 'object' ? next.tiktok : {};
    for (const k of ['apiKey', 'sessionId', 'ttTargetIdc']) {
      if (snap.tiktokAdvanced[k] !== undefined) next.tiktok[k] = snap.tiktokAdvanced[k];
    }
  }
  store.settings = sanitizeSettings(next);
  store.saveSettings();
  game.settings = store.settings;
  tiktok.autoReconnect = store.settings.tiktok.autoReconnect;
}

function applySnapshotCustomLogos(list) {
  if (!Array.isArray(list)) return;
  const clean = list
    .filter(c => c && c.id && c.name)
    .map(c => ({
      id: String(c.id),
      name: String(c.name).trim().slice(0, 60),
      aliases: Array.isArray(c.aliases) ? c.aliases.map(a => String(a)).filter(Boolean) : [],
      file: typeof c.file === 'string' ? c.file : '',
      imageUrl: typeof c.imageUrl === 'string' ? c.imageUrl : '',
    }));
  const sig = (arr) => JSON.stringify(arr.map(c => [c.id, c.name, c.aliases, c.file, c.imageUrl]));
  if (sig(clean) === sig(Array.isArray(store.customLogos) ? store.customLogos : [])) return;
  store.customLogos = clean;
  store.saveCustomLogos();
  if (typeof logos.setCustomLogos === 'function') logos.setCustomLogos(clean);
}

function applyIncomingSnapshot(raw) {
  let snap = raw;
  if (typeof raw === 'string') {
    if (!raw) return false;
    try { snap = JSON.parse(raw); } catch { return false; }
  }
  if (!snap || typeof snap !== 'object') return false;
  let changed = false;
  try {
    changed = game.importSnapshot(snap);
  } catch (err) {
    console.warn('[sync] import état:', (err && err.message) || err);
    return false;
  }
  if (changed) {
    try {
      applySnapshotSettings(snap);
      applySnapshotCustomLogos(snap.customLogos);
    } catch (err) {
      console.warn('[sync] réglages:', (err && err.message) || err);
    }
    scheduleBroadcast();
  }
  if (Array.isArray(snap.events) && snap.events.length) {
    try { eventLog.merge(snap.events); } catch { /* ignore */ }
  }
  return changed;
}

// ── Diffusion WebSocket — mode local ────────────────────────────────────────
let broadcastQueued = false;
function scheduleBroadcast() {
  if (broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    broadcastStateLocal();
  });
}

function broadcastStateLocal() {
  if (!wss || !wss.clients.size) return;
  let pub = null;
  let ctrl = null;
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;
    if (ws.role === 'control') {
      if (!ctrl) ctrl = JSON.stringify({ type: 'state', ...localBuildState('control') });
      ws.send(ctrl);
    } else {
      if (!pub) pub = JSON.stringify({ type: 'state', ...localBuildState('overlay') });
      ws.send(pub);
    }
  }
}

function broadcastEventLocal(event) {
  if (!wss) return;
  const payload = JSON.stringify({ type: 'event', event });
  for (const ws of wss.clients) {
    if (ws.readyState === 1) {
      try { ws.send(payload); } catch { /* ignore */ }
    }
  }
}

function sendLocalStateTo(ws) {
  if (ws.readyState !== 1) return;
  try { ws.send(JSON.stringify({ type: 'state', ...localBuildState(ws.role) })); } catch { /* ignore */ }
}

if (wss) {
  wss.on('connection', (ws, req) => {
    let role = 'overlay';
    try {
      const u = new URL(req.url, 'http://localhost');
      if (u.searchParams.get('role') === 'control') role = 'control';
    } catch { /* ignore */ }
    ws.role = role;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg && msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      } catch { /* ignore */ }
    });
    ws.on('error', () => { /* ignore */ });
    sendLocalStateTo(ws);
  });

  setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { try { ws.terminate(); } catch { /* ignore */ } continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30000).unref?.();
}

// ── Boucle de jeu ───────────────────────────────────────────────────────────
setInterval(() => {
  try { game.tick(); } catch (err) { console.error('[game] tick:', err); }
}, 250);

setInterval(() => {
  if (wss && wss.clients.size) broadcastStateLocal();
}, 400);

game.on('change', scheduleBroadcast);

// Résout le choix de musique d'un viewer (titré gagné par un cadeau) puis
// diffuse l'événement musicPlay à l'overlay (ou une erreur claire).
async function handleMusicRequest(evt) {
  const user = evt && evt.user ? evt.user : {};
  const nickname = user.nickname || user.uniqueId || 'viewer';
  const query = String((evt && evt.query) || '').trim();
  try {
    const result = await youtube.resolveMusicInput(query);
    const request = {
      id: (evt && evt.requestId) || ('mr' + Date.now().toString(36)),
      user: { uniqueId: user.uniqueId || '', nickname, avatar: user.avatar || '' },
      query,
      videoId: result.videoId,
      title: result.title,
      author: result.author || '',
      url: result.url || ('https://www.youtube.com/watch?v=' + result.videoId),
      duration: Number(result.duration) || 0,
      at: Date.now(),
    };
    game.setActiveMusicRequest({ ...request, status: 'playing' });
    game.pushSystem(`🎵 @${nickname} a choisi : ${result.title}${result.author ? ' — ' + result.author : ''}`);
    game.emit('event', { type: 'musicPlay', request });
    game.emit('change');
  } catch (err) {
    const msg = (err && err.message) || 'Aucune musique trouvée.';
    // Titre introuvable : la musique en cours continue et le viewer récupère
    // son crédit pour pouvoir réessayer avec un autre nom.
    const credits = game.refundMusicPick(evt && evt.key, user);
    game.pushSystem(`❌ @${nickname} : ${msg} La musique en cours continue${credits > 0 ? ' — crédit conservé, réessaie dans ton prochain message' : ''}.`);
    game.emit('event', {
      type: 'musicRequestError',
      user: { uniqueId: user.uniqueId || '', nickname, avatar: user.avatar || '' },
      query,
      error: msg,
      keptMusic: true,
      refunded: credits > 0,
    });
    game.emit('change');
  }
}

game.on('event', event => {
  if (event && event.type === 'musicRequest') {
    handleMusicRequest(event).catch(err => console.error('[musique] demande:', err));
    return;
  }
  const entry = eventLog.push(event);
  broadcastEventLocal(entry);
  scheduleBroadcast();
});

// ── Événements TikTok → jeu ─────────────────────────────────────────────────
tiktok.on('status', () => scheduleBroadcast());
tiktok.on('chat', ({ user, comment }) => game.handleChat({ user, comment, source: 'tiktok' }));
tiktok.on('gift', gift => game.handleGift(gift));
tiktok.on('like', count => game.handleLike(count));
tiktok.on('viewers', n => game.setViewers(n));

// En local (un seul processus), le jeu démarre dès le chargement du module.
// Sur Vercel, plusieurs instances isolées démarrent en parallèle : on ne crée
// pas de manche aléatoire ici. Chaque instance adopte le snapshot d'un client
// ou s'amorce de façon déterministe (même graine, même logo) à la première
// requête /api/state, sans jamais écraser une session établie (rev > 0).
if (!ON_VERCEL) {
  try { game.nextRound(); } catch (err) { console.error('[game] démarrage:', err); }
  try { logos.startPrewarm(); } catch (err) { console.error('[logos] préchauffage:', err); }
}

// ── Réglages (mode local) ───────────────────────────────────────────────────
function persistSettings() {
  store.saveSettings();
  game.settings = store.settings;
  game.bumpRev();
  scheduleBroadcast();
  return store.settings;
}

function updateSettings(patch = {}) {
  const current = store.settings;
  const next = JSON.parse(JSON.stringify(current));
  for (const k of ['roundDuration', 'nextDelay', 'autoNext', 'guessBoardSize', 'startBlur', 'showChat', 'showGiftBoard', 'showGuessBoard', 'background', 'masterVolume', 'alertsVolume', 'voiceVolume']) {
    if (patch[k] !== undefined) next[k] = patch[k];
  }
  if (patch.username !== undefined) next.username = sanitizeUsername(patch.username);
  if (patch.music && typeof patch.music === 'object') {
    next.music = next.music && typeof next.music === 'object' ? next.music : {};
    for (const k of ['url', 'volume', 'enabled', 'requestDiamonds', 'skipSeq', 'playSeq', 'fallbackBuiltin']) {
      if (patch.music[k] !== undefined) next.music[k] = patch.music[k];
    }
  }
  if (patch.tiktok && typeof patch.tiktok === 'object') {
    for (const k of ['apiKey', 'sessionId', 'ttTargetIdc', 'autoReconnect']) {
      if (patch.tiktok[k] !== undefined) next.tiktok[k] = patch.tiktok[k];
    }
  }
  // Mise en page : fusion bloc par bloc pour accepter les mises à jour partielles.
  let layoutTouched = false;
  if (patch.layout && typeof patch.layout === 'object') {
    next.layout = next.layout && typeof next.layout === 'object' ? next.layout : {};
    for (const id of LAYOUT_BLOCKS) {
      if (patch.layout[id] && typeof patch.layout[id] === 'object') {
        next.layout[id] = { ...(next.layout[id] || {}), ...patch.layout[id] };
        layoutTouched = true;
      }
    }
  }
  // Les interrupteurs d'affichage historiques restent synchronisés avec la
  // visibilité des blocs de la mise en page.
  const syncMap = { showChat: 'chat', showGiftBoard: 'giftBoard', showGuessBoard: 'guessBoard' };
  for (const [settingKey, blockId] of Object.entries(syncMap)) {
    if (patch[settingKey] !== undefined) {
      next.layout = next.layout && typeof next.layout === 'object' ? next.layout : {};
      next.layout[blockId] = { ...(next.layout[blockId] || {}), visible: !!patch[settingKey] };
      layoutTouched = true;
    }
  }
  if (layoutTouched) next.layoutUpdatedAt = Date.now();
  store.settings = sanitizeSettings(next);
  store.saveSettings();
  game.settings = store.settings;
  // Changer de playlist ou couper la musique annule le rattrapage d'une
  // ancienne demande de musique (évite de rejouer un titre sur un nouvel overlay).
  if (patch.music && (patch.music.url !== undefined || patch.music.enabled === false)) {
    game.activeMusicRequest = null;
  }
  tiktok.autoReconnect = store.settings.tiktok.autoReconnect;
  game.reanchor();
  game.bumpRev();
  scheduleBroadcast();
  return store.settings;
}

function publicSettings(settings) {
  return {
    roundDuration: settings.roundDuration, nextDelay: settings.nextDelay, autoNext: settings.autoNext,
    guessBoardSize: settings.guessBoardSize,
    startBlur: settings.startBlur,
    showChat: settings.showChat, showGiftBoard: settings.showGiftBoard, showGuessBoard: settings.showGuessBoard,
    background: settings.background, masterVolume: settings.masterVolume,
    alertsVolume: settings.alertsVolume, voiceVolume: settings.voiceVolume,
    music: settings.music,
    layout: settings.layout, layoutUpdatedAt: Number(settings.layoutUpdatedAt) || 0,
    username: settings.username,
    tiktokAutoReconnect: settings.tiktok.autoReconnect !== false,
  };
}

// ── Aides sons ──────────────────────────────────────────────────────────────
function isValidSoundTarget(target) {
  const t = String(target || '');
  return t === 'win' || /^tier[0-3]$/.test(t);
}

function getSoundTargetLocal(target) {
  const t = String(target || '');
  if (t === 'win') return store.settings.sounds.win;
  const m = /^tier([0-3])$/.exec(t);
  if (m) return store.settings.sounds.tiers[Number(m[1])] || null;
  return null;
}

function removeSoundFile(filename) {
  if (!filename) return;
  blobstore.removeBlob(path.basename(String(filename))).catch(() => {});
}

const AUDIO_EXT_BY_MIME = {
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
  'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac',
  'audio/webm': '.webm', 'video/mp4': '.m4a', 'video/webm': '.webm',
};
const ALLOWED_AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm']);
const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const IMAGE_EXT_BY_MIME = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp',
  'image/gif': '.gif', 'image/svg+xml': '.svg',
};
const SOUND_MIME_BY_EXT = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.webm': 'audio/webm',
};

function extOf(filename) {
  return path.extname(String(filename || '')).toLowerCase();
}

// ── Aides routes ────────────────────────────────────────────────────────────
function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// ── API ─────────────────────────────────────────────────────────────────────
app.get('/api/health', asyncRoute(async (req, res) => {
  res.json({
    ok: true,
    time: Date.now(),
    mode: 'local',
    host: ON_VERCEL ? 'vercel' : 'node',
    node: process.version,
    instance: INSTANCE_ID,
    ws: !ON_VERCEL,
    layoutUpdatedAt: Number(store.settings.layoutUpdatedAt) || 0,
  });
}));

async function handleStateRequest(req, res) {
  const role = roleOfReq(req);
  // Snapshot porté par le client (POST JSON { sync } ou GET ?sync=) : on
  // synchronise l'instance avant de calculer l'état renvoyé.
  if (req.body && typeof req.body === 'object') {
    if (req.body.sync !== undefined) applyIncomingSnapshot(req.body.sync);
    if (req.body._sync !== undefined) applyIncomingSnapshot(req.body._sync);
  } else if (req.query && req.query.sync !== undefined) {
    applyIncomingSnapshot(req.query.sync);
  }
  if (ON_VERCEL && !game.current && (!game.round || game.round <= 0)) {
    try { game.bootstrap(); } catch (err) { console.error('[game] amorçage:', err); }
  }
  // Sur Vercel (sans WebSocket), le polling de /api/state sert aussi de
  // horloge au jeu : on avance la révélation / l'enchaînement automatique ici
  // pour que le jeu continue même si les timers de l'instance sont gelés.
  try { game.tick(); } catch (err) { console.error('[game] tick:', err); }
  const state = localBuildState(role);
  try {
    state.rev = game.rev;
    state.sync = buildSyncSnapshot(role);
  } catch { /* ignore */ }
  res.set('Cache-Control', 'no-store');
  res.json(state);
}

app.get('/api/state', asyncRoute(handleStateRequest));
app.post('/api/state', asyncRoute(handleStateRequest));

app.post('/api/connect', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const name = sanitizeUsername(body.username);
  if (!name) return res.status(400).json({ error: 'Entre ton pseudo TikTok (sans le @).' });
  const patch = { username: name, tiktok: {} };
  if (body.apiKey !== undefined) patch.tiktok.apiKey = body.apiKey;
  if (body.sessionId !== undefined) patch.tiktok.sessionId = body.sessionId;
  if (body.ttTargetIdc !== undefined) patch.tiktok.ttTargetIdc = body.ttTargetIdc;
  if (body.autoReconnect !== undefined) patch.tiktok.autoReconnect = body.autoReconnect;
  const st = updateSettings(patch);
  try {
    await tiktok.connect({
      username: name,
      apiKey: st.tiktok.apiKey,
      sessionId: st.tiktok.sessionId,
      ttTargetIdc: st.tiktok.ttTargetIdc,
      autoReconnect: st.tiktok.autoReconnect,
    });
    res.json({ ok: true, status: tiktok.snapshot() });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Connexion impossible', status: tiktok.snapshot() });
  }
}));

app.post('/api/disconnect', asyncRoute(async (req, res) => {
  try { await tiktok.disconnect(); } catch { /* ignore */ }
  res.json({ ok: true, status: tiktok.snapshot() });
}));

app.post('/api/game/next', asyncRoute(async (req, res) => {
  const logo = game.nextRound();
  res.json({ ok: true, round: game.round, logo: logo ? { id: logo.id, name: logo.name } : null });
}));

app.post('/api/game/reveal', asyncRoute(async (req, res) => {
  const ok = game.revealManual();
  res.json({ ok, answer: game.current ? game.current.name : null });
}));

app.post('/api/game/pause', asyncRoute(async (req, res) => {
  const pausedArg = req.body && req.body.paused !== undefined ? req.body.paused : undefined;
  const paused = game.setPaused(pausedArg);
  res.json({ ok: true, paused });
}));

app.post('/api/settings', asyncRoute(async (req, res) => {
  const patch = req.body || {};
  const settings = updateSettings(patch);
  res.json({ ok: true, settings: publicSettings(settings) });
}));

app.post('/api/leaderboards/reset', asyncRoute(async (req, res) => {
  const which = (req.body && req.body.which) || 'all';
  game.resetLeaderboard(which);
  res.json({ ok: true });
}));

app.post('/api/simulate/guess', asyncRoute(async (req, res) => {
  const { username, message } = req.body || {};
  if (!message) return res.status(400).json({ error: 'Message vide' });
  const name = String(username || 'Testeur').trim().slice(0, 30) || 'Testeur';
  const result = game.handleChat({
    user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
    comment: String(message),
    source: 'sim',
  });
  res.json({ ok: true, ...result });
}));

app.post('/api/simulate/gift', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const name = String(body.username || 'Testeur').trim().slice(0, 30) || 'Testeur';
  const giftName = String(body.giftName || 'Rose').trim().slice(0, 40) || 'Rose';
  const diamonds = Number(body.diamonds);
  const count = Number(body.count) || 1;
  const result = game.handleGift({
    user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
    giftName,
    diamonds: Number.isFinite(diamonds) ? Math.max(0, diamonds) : 1,
    count: Math.max(1, Math.min(9999, count)),
  });
  res.json({ ok: true, ...result });
}));

// ── Musique Deezer (API publique, lecture complète via YouTube) ─────────────
app.get('/api/deezer/resolve', asyncRoute(async (req, res) => {
  try {
    const data = await deezer.resolveDeezer(String(req.query.url || ''));
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(400).json({ error: (err && err.message) || 'Lien Deezer invalide.' });
  }
}));

// Extrait 30 s de secours (si le titre n'est pas lisible en entier sur YouTube).
app.get('/api/deezer/preview/:id', asyncRoute(async (req, res) => {
  try {
    const url = await deezer.getPreviewUrl(String(req.params.id || ''));
    res.set('Cache-Control', 'no-store');
    res.redirect(302, url);
  } catch (err) {
    res.status(404).json({ error: (err && err.message) || 'Extrait Deezer indisponible.' });
  }
}));

// Recherche YouTube (titres complets pour les playlists Deezer + choix des viewers).
app.get('/api/music/search', asyncRoute(async (req, res) => {
  try {
    const result = await youtube.searchYouTube(String(req.query.q || ''));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: (err && err.message) || 'Recherche musique impossible.' });
  }
}));

// Titre / auteur d'une vidéo YouTube (affichage « musique en cours » sur l'overlay).
app.get('/api/youtube/oembed', asyncRoute(async (req, res) => {
  try {
    const result = await youtube.fetchVideoMeta(String(req.query.v || ''));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: (err && err.message) || 'Informations vidéo indisponibles.' });
  }
}));

// Musique : lance (ou relance) la lecture dans l'overlay. Active la musique et
// bascule sur la musique intégrée si aucun lien n'est configuré.
app.post('/api/music/play', asyncRoute(async (req, res) => {
  const next = JSON.parse(JSON.stringify(store.settings));
  next.music = next.music && typeof next.music === 'object' ? next.music : {};
  next.music.enabled = true;
  if (!String(next.music.url || '').trim()) next.music.url = 'builtin';
  next.music.playSeq = (Number(next.music.playSeq) || 0) + 1;
  store.settings = sanitizeSettings(next);
  game.activeMusicRequest = null;
  persistSettings();
  res.json({ ok: true, music: store.settings.music });
}));

// Musique : réinitialise tous les réglages (lien, volume, cadeau, secours) et
// coupe la musique dans l'overlay.
app.post('/api/music/reset', asyncRoute(async (req, res) => {
  const next = JSON.parse(JSON.stringify(store.settings));
  next.music = { ...DEFAULT_SETTINGS.music };
  store.settings = sanitizeSettings(next);
  game.activeMusicRequest = null;
  persistSettings();
  res.json({ ok: true, music: store.settings.music });
}));

// Musique suivante : incrémente le compteur écouté par l'overlay.
app.post('/api/music/next', asyncRoute(async (req, res) => {
  const next = JSON.parse(JSON.stringify(store.settings));
  next.music = next.music && typeof next.music === 'object' ? next.music : {};
  next.music.skipSeq = (Number(next.music.skipSeq) || 0) + 1;
  store.settings = sanitizeSettings(next);
  store.saveSettings();
  game.settings = store.settings;
  game.activeMusicRequest = null;
  game.bumpRev();
  scheduleBroadcast();
  res.json({ ok: true, skipSeq: store.settings.music.skipSeq });
}));

// ── Logos ───────────────────────────────────────────────────────────────────
app.get('/api/logos', asyncRoute(async (req, res) => {
  res.json({ ...logos.stats(), custom: store.customLogos });
}));

app.post('/api/logos/custom', upload.single('image'), asyncRoute(async (req, res) => {
  if (req.body && typeof req.body === 'object' && req.body._sync !== undefined) {
    try { applyIncomingSnapshot(req.body._sync); } catch { /* ignore */ }
  }
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Le nom du logo doit faire au moins 2 caractères.' });
  const aliases = String(body.aliases || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).slice(0, 20);
  const imageUrl = String(body.imageUrl || '').trim();
  const file = req.file;
  if (imageUrl && !/^https?:\/\//i.test(imageUrl)) return res.status(400).json({ error: "L'URL de l'image doit commencer par http(s)://" });
  let imgExt = '';
  if (file) {
    imgExt = extOf(file.originalname) || IMAGE_EXT_BY_MIME[file.mimetype] || '';
    if (!ALLOWED_IMAGE_EXT.has(imgExt)) return res.status(400).json({ error: 'Format image accepté : png, jpg, webp, gif, svg.' });
    if (!String(file.mimetype || '').startsWith('image/') && imgExt !== '.svg') return res.status(400).json({ error: 'Fichier image invalide.' });
  }
  if (!file && !imageUrl) return res.status(400).json({ error: 'Ajoute une image (fichier ou URL).' });

  if (file) {
    const entry = logos.addCustom({ name, aliases, imageUrl: '', fileBuffer: file.buffer, fileExt: imgExt });
    game.bumpRev();
    scheduleBroadcast();
    return res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
  }
  const entry = logos.addCustom({ name, aliases, imageUrl });
  game.bumpRev();
  scheduleBroadcast();
  res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
}));

// Réinitialise la liste des logos personnalisés (supprime tous les logos perso).
app.post('/api/logos/reset', asyncRoute(async (req, res) => {
  const removed = typeof logos.resetCustom === 'function' ? logos.resetCustom() : 0;
  game.bumpRev();
  scheduleBroadcast();
  res.json({ ok: true, removed });
}));

app.delete('/api/logos/custom/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  const ok = logos.removeCustom(id);
  if (!ok) return res.status(404).json({ error: 'Logo introuvable (seuls les logos personnalisés peuvent être supprimés).' });
  game.bumpRev();
  scheduleBroadcast();
  res.json({ ok: true });
}));

app.get('/api/logo-image/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  try {
    const img = await logos.getImage(id);
    if (!img) return res.status(404).json({ error: 'Logo introuvable' });
    res.set('Content-Type', img.contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(img.buffer);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Erreur image' });
  }
}));

// ── Sons ────────────────────────────────────────────────────────────────────
app.post('/api/sounds/upload', upload.single('audio'), asyncRoute(async (req, res) => {
  if (req.body && typeof req.body === 'object' && req.body._sync !== undefined) {
    try { applyIncomingSnapshot(req.body._sync); } catch { /* ignore */ }
  }
  const targetName = String((req.body && req.body.target) || '');
  if (!isValidSoundTarget(targetName)) return res.status(400).json({ error: 'Cible audio invalide' });
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Aucun fichier audio reçu' });
  let ext = extOf(file.originalname);
  if (!ALLOWED_AUDIO_EXT.has(ext)) ext = AUDIO_EXT_BY_MIME[file.mimetype] || '';
  if (!ext) return res.status(400).json({ error: 'Format audio accepté : mp3, wav, ogg, m4a, aac, flac.' });
  const filename = 'snd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7) + ext;

  const target = getSoundTargetLocal(targetName);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  try {
    fs.mkdirSync(DIRS.sounds, { recursive: true });
    fs.writeFileSync(path.join(DIRS.sounds, filename), file.buffer);
  } catch (err) {
    return res.status(500).json({ error: "Écriture du fichier audio impossible : " + err.message });
  }
  removeSoundFile(target.file);
  target.file = filename;
  target.url = '';
  persistSettings();
  res.json({ ok: true, target: targetName, file: filename });
}));

app.post('/api/sounds/url', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const targetName = String(body.target || '');
  if (!isValidSoundTarget(targetName)) return res.status(400).json({ error: 'Cible audio invalide' });
  const raw = String(body.url || '').trim();
  if (!raw) return res.status(400).json({ error: 'Colle un lien MyInstant ou un lien .mp3' });
  let resolved;
  try {
    resolved = await sounds.resolveSoundUrl(raw);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Lien audio invalide' });
  }
  const target = getSoundTargetLocal(targetName);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  removeSoundFile(target.file);
  target.file = '';
  target.url = resolved;
  persistSettings();
  res.json({ ok: true, target: targetName, url: resolved });
}));

app.post('/api/sounds/reset', asyncRoute(async (req, res) => {
  const targetName = String((req.body && req.body.target) || '');
  if (!isValidSoundTarget(targetName)) return res.status(400).json({ error: 'Cible audio invalide' });
  const target = getSoundTargetLocal(targetName);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  removeSoundFile(target.file);
  target.file = '';
  target.url = '';
  persistSettings();
  res.json({ ok: true });
}));

app.get('/api/resolve-sound', async (req, res) => {
  try {
    const url = await sounds.resolveSoundUrl(String(req.query.url || ''));
    res.json({ ok: true, url });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sound-proxy', async (req, res) => {
  try {
    const entry = await sounds.proxySound(String(req.query.url || ''));
    res.set('Content-Type', entry.contentType || 'audio/mpeg');
    res.set('Content-Length', String(entry.buffer.length));
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(entry.buffer);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Son indisponible' });
  }
});

// Fichiers audio importés (data/sounds en local, /tmp sur Vercel).
app.get('/sounds/:file', asyncRoute(async (req, res) => {
  const rawName = String(req.params.file || '');
  const name = path.basename(rawName);
  const ext = extOf(name);
  if (!name || name !== rawName || !SOUND_MIME_BY_EXT[ext]) {
    return res.status(404).json({ error: 'Son introuvable' });
  }
  const buf = await blobstore.getBlob(name);
  if (!buf || !buf.length) return res.status(404).json({ error: 'Son introuvable' });
  res.set('Content-Type', SOUND_MIME_BY_EXT[ext]);
  res.set('Content-Length', String(buf.length));
  res.set('Cache-Control', 'public, max-age=604800');
  res.send(buf);
}));

// ── Pages & statiques ───────────────────────────────────────────────────────
// Redirections pratiques (noms d'URL courants)
app.get(['/studio', '/studio/', '/dashboard', '/dashboard/'], (req, res) => res.redirect(302, '/control'));
app.get(['/live', '/live/'], (req, res) => res.redirect(302, '/overlay'));

function sendPage(file) {
  return (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(VIEWS_DIR, file), err => {
      if (err && !res.headersSent) {
        console.error('[pages] impossible de servir', file, err.message);
        res.status(500).type('html').send(PAGE_404);
      }
    });
  };
}

app.use(express.static(PUBLIC_DIR, { index: false, maxAge: 0 }));
app.get(['/', '/index.html'], sendPage('index.html'));
app.get(['/overlay', '/overlay/'], sendPage('overlay.html'));
app.get(['/control', '/control/'], sendPage('control.html'));
app.get(['/audio', '/audio/'], sendPage('audio.html'));

app.use('/api', (req, res) => res.status(404).json({ error: 'Route API introuvable' }));

// Page 404 conviviale (pages HTML)
const PAGE_404 = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Page introuvable — Devine le Logo LIVE</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    font-family: 'Segoe UI', Arial, sans-serif; color: #f6f3ff; text-align: center;
    background: radial-gradient(800px 500px at 10% 0%, rgba(168,85,247,.35), transparent 60%),
      radial-gradient(800px 500px at 95% 100%, rgba(255,61,154,.28), transparent 60%), #060313; }
  .card { max-width: 580px; padding: 40px 34px; border-radius: 26px; background: rgba(255,255,255,.05);
    border: 1px solid rgba(255,255,255,.12); box-shadow: 0 30px 80px rgba(0,0,0,.5); }
  .code { font-family: Impact, 'Arial Narrow', sans-serif; font-size: 96px; line-height: 1; letter-spacing: 2px;
    background: linear-gradient(90deg, #ff4fa8, #ffd43b 50%, #35e6ff); -webkit-background-clip: text; background-clip: text; color: transparent; }
  h1 { font-size: 26px; margin: 10px 0; }
  p { color: rgba(246,243,255,.68); line-height: 1.6; font-size: 15px; margin-bottom: 22px; }
  .btns { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  a { display: inline-flex; align-items: center; gap: 6px; padding: 12px 20px; border-radius: 13px; font-weight: 800;
    font-size: 14px; text-decoration: none; color: #fff; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.16); }
  a.primary { background: linear-gradient(135deg, #ff3d9a, #a855f7); border-color: transparent; }
  code { background: rgba(255,255,255,.1); padding: 1px 6px; border-radius: 6px; font-size: .92em; }
  small { display: block; margin-top: 18px; color: rgba(246,243,255,.42); font-size: 12.5px; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <div class="code">404</div>
    <h1>Oups, cette page n'existe pas…</h1>
    <p>Le lien que tu as suivi est peut-être erroné, ou la page a été déplacée. Le jeu se pilote depuis le studio et s'affiche dans l'overlay.</p>
    <div class="btns">
      <a class="primary" href="/control">🎛️ Ouvrir le studio</a>
      <a href="/overlay">📺 Ouvrir l'overlay</a>
      <a href="/">🏠 Accueil</a>
    </div>
    <small>Astuce : si tu as ouvert le fichier index.html directement dans ton navigateur, lance plutôt <code>npm start</code> dans le dossier du projet puis ouvre <code>http://localhost:3000</code>.</small>
  </div>
</body>
</html>`;

app.use((req, res) => {
  if (req.method !== 'GET') return res.status(404).json({ error: 'Route introuvable' });
  res.status(404).type('html').send(PAGE_404);
});

// Gestion des erreurs (upload, JSON, etc.)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      error: err.code === 'LIMIT_FILE_SIZE'
        ? `Fichier trop volumineux (${MAX_UPLOAD_MB} Mo maximum${ON_VERCEL ? ' sur Vercel' : ''}).`
        : 'Erreur upload : ' + err.message,
    });
  }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse.' });
  console.error('[server] erreur:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: (err && err.message) || 'Erreur serveur' });
});

// ── Démarrage ───────────────────────────────────────────────────────────────
if (ON_VERCEL) {
  // Sur Vercel : on exporte directement l'application Express (handler
  // (req, res) officiel du preset Express). Pas de server.listen(), pas de
  // proxy http.Server : le runtime appelle app(req, res) et tout fonctionne
  // (pages, API, /api/state interrogé en polling par le studio et l'overlay).
  console.log('🎯 Devine le Logo LIVE — fonction Vercel prête (moteur intégré, sans stockage externe)');
} else {
  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`\n[serveur] Le port ${PORT} est déjà utilisé. Ferme l'autre instance ou lance avec PORT=4000.\n`);
    } else {
      console.error('[serveur] erreur:', err);
    }
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`\n🎯 Devine le Logo LIVE — serveur prêt`);
    console.log(`   Site / Studio : http://localhost:${PORT}/control`);
    console.log(`   Overlay LIVE  : http://localhost:${PORT}/overlay`);
    console.log(`   Accueil       : http://localhost:${PORT}/\n`);
  });
}

// En local, `node server.js` écoute sur PORT et exporte le serveur HTTP.
// Sur Vercel, on exporte l'application Express (fonction (req, res)).
module.exports = ON_VERCEL ? app : server;

process.on('unhandledRejection', err => { console.warn('[unhandledRejection]', (err && err.message) || err); });
process.on('uncaughtException', err => { console.error('[uncaughtException]', err); });
