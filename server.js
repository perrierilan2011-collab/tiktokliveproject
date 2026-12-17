'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { store, DIRS, sanitizeSettings } = require('./daemon/lib/store');
const blobstore = require('./daemon/lib/blobstore');
const logos = require('./daemon/lib/logos');
const sounds = require('./daemon/lib/sounds');
const { sanitizeUsername } = require('./daemon/lib/usernames');
const { EventLog } = require('./daemon/lib/event-log');
const { buildState, refreshStateForSend } = require('./daemon/lib/state');
const { Game } = require('./daemon/lib/game');

// Deux modes :
//  - local  : un seul processus Node (Express + WebSocket + moteur en mémoire + accès TikTok direct)
//  - vercel : fonction serverless stateless (Express + WebSocket) qui lit/écrit dans Redis
//             et dialogue avec le daemon « engine » (moteur + connexion TikTok).
const APP_MODE = String(process.env.APP_MODE || '').toLowerCase();
const IS_VERCEL = APP_MODE === 'vercel'
  ? true
  : APP_MODE === 'local'
    ? false
    : !!(process.env.VERCEL || process.env.VERCEL_ENV);

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// En Vercel, le corps des requêtes est limité à 4,5 Mo par la plateforme.
const MAX_UPLOAD_BYTES = (IS_VERCEL ? 4 : 8) * 1024 * 1024;
const MAX_UPLOAD_MB = IS_VERCEL ? 4 : 8;

const cloud = IS_VERCEL ? require('./cloud') : null;

const app = express();
const server = http.createServer(app);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ── Uploads (mémoire, 8 Mo max en local / 4 Mo max sur Vercel) ─────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

// ── Moteur de jeu + TikTok (mode local uniquement ; sur Vercel c'est le daemon) ──
let game = null;
let tiktok = null;
let eventLog = null;
if (!IS_VERCEL) {
  const { TikTokManager } = require('./daemon/lib/tiktok');
  game = new Game({ logos, store });
  tiktok = new TikTokManager();
  eventLog = new EventLog({ maxAgeMs: 30000, maxItems: 40 });
}

const wss = new WebSocketServer({ server, path: '/ws' });

function localBuildState(role) {
  return buildState({ role, game, store, tiktok, logos, events: eventLog.recent() });
}

// ── Diffusion WebSocket — mode local ────────────────────────────────────────
let broadcastQueued = false;
function scheduleBroadcast() {
  if (IS_VERCEL || broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    broadcastStateLocal();
  });
}

function broadcastStateLocal() {
  if (IS_VERCEL || !wss.clients.size) return;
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
  if (IS_VERCEL) return;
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

// ── Diffusion WebSocket — mode Vercel (état via Redis) ──────────────────────
function cloudSendState(ws, payload) {
  if (!ws || ws.readyState !== 1 || !payload) return;
  const role = ws.role === 'control' ? 'control' : 'overlay';
  const part = role === 'control' ? payload.control : payload.overlay;
  if (!part) return;
  try {
    ws.send(JSON.stringify({ type: 'state', ...refreshStateForSend(part, Date.now()) }));
  } catch { /* ignore */ }
}

async function cloudSendInitial(ws) {
  // Au démarrage du daemon, la clé d'état peut manquer pendant quelques
  // centaines de ms : on retente brièvement pour ne pas laisser l'overlay vide.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const payload = await cloud.readSnapshot();
      if (payload) { cloudSendState(ws, payload); return; }
    } catch (err) {
      if (attempt === 3) console.warn('[ws] état initial indisponible :', (err && err.message) || err);
    }
    if (ws.readyState !== 1) return;
    await new Promise(r => setTimeout(r, 500));
  }
}

let cloudSubStarted = false;
function ensureCloudSubscription() {
  if (!IS_VERCEL || cloudSubStarted) return;
  const sub = cloud.subscribeLive({
    onPayload: payload => {
      for (const ws of wss.clients) {
        if (ws.readyState === 1) cloudSendState(ws, payload);
      }
    },
    onSubscribed: () => {
      // après (re)connexion du subscriber Redis : resynchronise les clients ouverts
      if (!wss.clients.size) return;
      cloud.readSnapshot().then(payload => {
        for (const ws of wss.clients) {
          if (ws.readyState === 1) cloudSendState(ws, payload);
        }
      }).catch(() => { /* ignore */ });
    },
  });
  cloudSubStarted = !!sub;
}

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
  if (IS_VERCEL) {
    ensureCloudSubscription();
    if (cloud.isConfigured()) cloudSendInitial(ws);
  } else {
    sendLocalStateTo(ws);
  }
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch { /* ignore */ } continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000).unref?.();

// ── Boucle de jeu (mode local uniquement) ───────────────────────────────────
if (!IS_VERCEL) {
  setInterval(() => {
    try { game.tick(); } catch (err) { console.error('[game] tick:', err); }
  }, 250);

  setInterval(() => {
    if (wss.clients.size) broadcastStateLocal();
  }, 400);

  game.on('change', scheduleBroadcast);
  game.on('event', event => {
    const entry = eventLog.push(event);
    broadcastEventLocal(entry);
    scheduleBroadcast();
  });

  // ── Événements TikTok → jeu ───────────────────────────────────────────────
  tiktok.on('status', () => scheduleBroadcast());
  tiktok.on('chat', ({ user, comment }) => game.handleChat({ user, comment, source: 'tiktok' }));
  tiktok.on('gift', gift => game.handleGift(gift));
  tiktok.on('like', count => game.handleLike(count));
  tiktok.on('viewers', n => game.setViewers(n));
}

// ── Réglages (mode local) ───────────────────────────────────────────────────
function persistSettings() {
  store.saveSettings();
  game.settings = store.settings;
  scheduleBroadcast();
  return store.settings;
}

function updateSettings(patch = {}) {
  const current = store.settings;
  const next = JSON.parse(JSON.stringify(current));
  for (const k of ['roundDuration', 'nextDelay', 'autoNext', 'boostPerDiamond', 'startPixel', 'showChat', 'showGiftBoard', 'showGuessBoard', 'background', 'masterVolume']) {
    if (patch[k] !== undefined) next[k] = patch[k];
  }
  if (patch.tiktok && typeof patch.tiktok === 'object') {
    for (const k of ['apiKey', 'sessionId', 'ttTargetIdc', 'autoReconnect']) {
      if (patch.tiktok[k] !== undefined) next.tiktok[k] = patch.tiktok[k];
    }
  }
  store.settings = sanitizeSettings(next);
  store.saveSettings();
  game.settings = store.settings;
  tiktok.autoReconnect = store.settings.tiktok.autoReconnect;
  game.reanchor();
  scheduleBroadcast();
  return store.settings;
}

function publicSettings(settings) {
  return {
    roundDuration: settings.roundDuration, nextDelay: settings.nextDelay, autoNext: settings.autoNext,
    boostPerDiamond: settings.boostPerDiamond, startPixel: settings.startPixel,
    showChat: settings.showChat, showGiftBoard: settings.showGiftBoard, showGuessBoard: settings.showGuessBoard,
    background: settings.background, masterVolume: settings.masterVolume,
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
    Promise.resolve(fn(req, res, next)).catch(err => {
      if (IS_VERCEL && cloud && err instanceof cloud.CloudError) {
        return res.status(err.status || 503).json({ error: err.message });
      }
      next(err);
    });
  };
}

/** Envoie une commande au daemon et transforme une réponse en erreur HTTP si besoin. */
async function daemonCommand(cmd, args, opts) {
  return cloud.sendCommand(cmd, args, opts);
}

// ── API ─────────────────────────────────────────────────────────────────────
app.get('/api/health', asyncRoute(async (req, res) => {
  if (!IS_VERCEL) return res.json({ ok: true, time: Date.now(), mode: 'local' });
  const health = await cloud.getHealth();
  res.json(health);
}));

app.get('/api/state', asyncRoute(async (req, res) => {
  const role = req.query.role === 'control' ? 'control' : 'overlay';
  if (!IS_VERCEL) return res.json(localBuildState(role));
  const state = await cloud.readStateFor(role);
  if (!state) {
    return res.status(503).json({ error: "Le moteur du jeu n'a pas encore publié d'état. Vérifie que le daemon « engine » est en ligne." });
  }
  res.json(state);
}));

app.post('/api/connect', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const name = sanitizeUsername(body.username);
  if (!name) return res.status(400).json({ error: 'Entre ton pseudo TikTok (sans le @).' });
  if (IS_VERCEL) {
    const args = { username: name };
    for (const k of ['apiKey', 'sessionId', 'ttTargetIdc', 'autoReconnect']) {
      if (body[k] !== undefined) args[k] = body[k];
    }
    const reply = await daemonCommand('connect', args, { timeoutMs: 35000 });
    if (reply.ok === false) {
      return res.status(400).json({ error: reply.error || 'Connexion impossible', status: reply.status || null });
    }
    return res.json({ ok: true, status: reply.status });
  }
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
  if (IS_VERCEL) {
    const reply = await daemonCommand('disconnect', {}, { timeoutMs: 8000 });
    return res.json({ ok: true, status: reply.status || null });
  }
  try { await tiktok.disconnect(); } catch { /* ignore */ }
  res.json({ ok: true, status: tiktok.snapshot() });
}));

app.post('/api/game/next', asyncRoute(async (req, res) => {
  if (IS_VERCEL) {
    const reply = await daemonCommand('next');
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Action impossible' });
    return res.json(reply);
  }
  const logo = game.nextRound();
  res.json({ ok: true, round: game.round, logo: logo ? { id: logo.id, name: logo.name } : null });
}));

app.post('/api/game/reveal', asyncRoute(async (req, res) => {
  if (IS_VERCEL) {
    const reply = await daemonCommand('reveal');
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Action impossible' });
    return res.json({ ok: reply.ok, answer: reply.answer });
  }
  const ok = game.revealManual();
  res.json({ ok, answer: game.current ? game.current.name : null });
}));

app.post('/api/game/pause', asyncRoute(async (req, res) => {
  const pausedArg = req.body && req.body.paused !== undefined ? req.body.paused : undefined;
  if (IS_VERCEL) {
    const reply = await daemonCommand('pause', { paused: pausedArg });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Action impossible' });
    return res.json({ ok: true, paused: reply.paused });
  }
  const paused = game.setPaused(pausedArg);
  res.json({ ok: true, paused });
}));

app.post('/api/settings', asyncRoute(async (req, res) => {
  const patch = req.body || {};
  if (IS_VERCEL) {
    const reply = await daemonCommand('settings', { patch });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Réglages invalides' });
    return res.json({ ok: true, settings: reply.settings });
  }
  const settings = updateSettings(patch);
  res.json({ ok: true, settings: publicSettings(settings) });
}));

app.post('/api/leaderboards/reset', asyncRoute(async (req, res) => {
  const which = (req.body && req.body.which) || 'all';
  if (IS_VERCEL) {
    const reply = await daemonCommand('leaderboardsReset', { which });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Action impossible' });
    return res.json({ ok: true });
  }
  game.resetLeaderboard(which);
  res.json({ ok: true });
}));

app.post('/api/simulate/guess', asyncRoute(async (req, res) => {
  const { username, message } = req.body || {};
  if (!message) return res.status(400).json({ error: 'Message vide' });
  const name = String(username || 'Testeur').trim().slice(0, 30) || 'Testeur';
  if (IS_VERCEL) {
    const reply = await daemonCommand('simulateGuess', { username: name, message: String(message) });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Message refusé' });
    return res.json(reply);
  }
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
  if (IS_VERCEL) {
    const reply = await daemonCommand('simulateGift', {
      username: name,
      giftName,
      diamonds: Number.isFinite(diamonds) ? Math.max(0, diamonds) : 1,
      count: Math.max(1, Math.min(9999, count)),
    });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Cadeau refusé' });
    return res.json(reply);
  }
  const result = game.handleGift({
    user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
    giftName,
    diamonds: Number.isFinite(diamonds) ? Math.max(0, diamonds) : 1,
    count: Math.max(1, Math.min(9999, count)),
  });
  res.json({ ok: true, ...result });
}));

// ── Logos ───────────────────────────────────────────────────────────────────
app.get('/api/logos', asyncRoute(async (req, res) => {
  if (IS_VERCEL) {
    const custom = await cloud.getCustomLogos({ force: true });
    const stats = logos.stats();
    return res.json({ builtinCount: stats.builtinCount, customCount: custom.length, simpleIconCount: stats.simpleIconCount, custom });
  }
  res.json({ ...logos.stats(), custom: store.customLogos });
}));

app.post('/api/logos/custom', upload.single('image'), asyncRoute(async (req, res) => {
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

  if (IS_VERCEL) {
    await cloud.requireEngine();
    const id = 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const filename = file ? id + imgExt : '';
    if (file) await cloud.blobPut(filename, file.buffer);
    let reply;
    try {
      reply = await daemonCommand('addCustomLogo', {
        id, name, aliases, imageUrl: file ? '' : imageUrl, file: filename,
      });
    } catch (err) {
      if (filename) await cloud.blobRemove(filename).catch(() => {});
      throw err;
    }
    if (reply.ok === false) {
      if (filename) await cloud.blobRemove(filename).catch(() => {});
      return res.status(400).json({ error: reply.error || "Ajout du logo impossible" });
    }
    await cloud.getCustomLogos({ force: true }).catch(() => {});
    return res.json({ ok: true, logo: reply.logo });
  }

  if (file) {
    const entry = logos.addCustom({ name, aliases, imageUrl: '', fileBuffer: file.buffer, fileExt: imgExt });
    scheduleBroadcast();
    return res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
  }
  const entry = logos.addCustom({ name, aliases, imageUrl });
  scheduleBroadcast();
  res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
}));

app.delete('/api/logos/custom/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  if (IS_VERCEL) {
    const reply = await daemonCommand('removeCustomLogo', { id });
    if (reply.ok === false) {
      return res.status(404).json({ error: reply.error || 'Logo introuvable (seuls les logos personnalisés peuvent être supprimés).' });
    }
    await cloud.getCustomLogos({ force: true }).catch(() => {});
    return res.json({ ok: true });
  }
  const ok = logos.removeCustom(id);
  if (!ok) return res.status(404).json({ error: 'Logo introuvable (seuls les logos personnalisés peuvent être supprimés).' });
  scheduleBroadcast();
  res.json({ ok: true });
}));

app.get('/api/logo-image/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  try {
    if (IS_VERCEL && /^c-/.test(id)) {
      // synchronise les logos perso depuis Redis (et branche les blobs) avant de résoudre l'image
      await cloud.getCustomLogos().catch(() => {});
    }
    let img = await logos.getImage(id);
    if (IS_VERCEL && !img && /^c-/.test(id)) {
      await cloud.getCustomLogos({ force: true }).catch(() => {});
      img = await logos.getImage(id);
    }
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
  const targetName = String((req.body && req.body.target) || '');
  if (!isValidSoundTarget(targetName)) return res.status(400).json({ error: 'Cible audio invalide' });
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Aucun fichier audio reçu' });
  let ext = extOf(file.originalname);
  if (!ALLOWED_AUDIO_EXT.has(ext)) ext = AUDIO_EXT_BY_MIME[file.mimetype] || '';
  if (!ext) return res.status(400).json({ error: 'Format audio accepté : mp3, wav, ogg, m4a, aac, flac.' });
  const filename = 'snd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7) + ext;

  if (IS_VERCEL) {
    await cloud.requireEngine();
    await cloud.blobPut(filename, file.buffer);
    let reply;
    try {
      reply = await daemonCommand('setSoundFile', { target: targetName, file: filename });
    } catch (err) {
      await cloud.blobRemove(filename).catch(() => {});
      throw err;
    }
    if (reply.ok === false) {
      await cloud.blobRemove(filename).catch(() => {});
      return res.status(400).json({ error: reply.error || 'Cible audio invalide' });
    }
    if (reply.oldFile) blobstore.evict(reply.oldFile);
    return res.json({ ok: true, target: targetName, file: filename });
  }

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
  if (IS_VERCEL) {
    const reply = await daemonCommand('setSoundUrl', { target: targetName, url: resolved });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Cible audio invalide' });
    if (reply.oldFile) blobstore.evict(reply.oldFile);
    return res.json({ ok: true, target: targetName, url: resolved });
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
  if (IS_VERCEL) {
    const reply = await daemonCommand('resetSound', { target: targetName });
    if (reply.ok === false) return res.status(400).json({ error: reply.error || 'Cible audio invalide' });
    if (reply.oldFile) blobstore.evict(reply.oldFile);
    return res.json({ ok: true });
  }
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

// Fichiers audio importés : disque en local, blob Redis sur Vercel.
app.get('/sounds/:file', asyncRoute(async (req, res) => {
  const rawName = String(req.params.file || '');
  const name = path.basename(rawName);
  const ext = extOf(name);
  if (!name || name !== rawName || !SOUND_MIME_BY_EXT[ext]) {
    return res.status(404).json({ error: 'Son introuvable' });
  }
  const buf = IS_VERCEL ? await cloud.blobGet(name) : await blobstore.getBlob(name);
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

app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: 0 }));
app.get(['/overlay', '/overlay/'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'overlay.html')));
app.get(['/control', '/control/'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'control.html')));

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
        ? `Fichier trop volumineux (${MAX_UPLOAD_MB} Mo maximum${IS_VERCEL ? ' sur Vercel' : ''}).`
        : 'Erreur upload : ' + err.message,
    });
  }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse.' });
  console.error('[server] erreur:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: (err && err.message) || 'Erreur serveur' });
});

// ── Démarrage ───────────────────────────────────────────────────────────────
server.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n[serveur] Le port ${PORT} est déjà utilisé. Ferme l'autre instance ou lance avec PORT=4000.\n`);
  } else {
    console.error('[serveur] erreur:', err);
  }
  process.exit(1);
});

// IMPORTANT : sur Vercel, @vercel/node intercepte http.Server.prototype.listen
// pendant le chargement du module pour récupérer le serveur (WebSockets inclus).
// Il faut donc TOUJOURS appeler server.listen(), même en production Vercel.
server.listen(PORT, () => {
  if (IS_VERCEL) {
    console.log('🎯 Devine le Logo LIVE — fonction Vercel prête (état via Redis + daemon engine)');
    return;
  }
  console.log(`\n🎯 Devine le Logo LIVE — serveur prêt`);
  console.log(`   Site / Studio : http://localhost:${PORT}/control`);
  console.log(`   Overlay LIVE  : http://localhost:${PORT}/overlay`);
  console.log(`   Accueil       : http://localhost:${PORT}/\n`);
  try { game.nextRound(); } catch (err) { console.error('[game] démarrage:', err); }
  logos.startPrewarm();
});

// Vercel détecte l'application Express et l'export par défaut (http.Server, pour
// les WebSockets). En local, `node server.js` écoute simplement sur PORT.
module.exports = server;

process.on('unhandledRejection', err => { console.warn('[unhandledRejection]', (err && err.message) || err); });
process.on('uncaughtException', err => { console.error('[uncaughtException]', err); });
