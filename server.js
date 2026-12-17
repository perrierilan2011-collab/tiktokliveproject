'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { store, DIRS, sanitizeSettings } = require('./lib/store');
const logos = require('./lib/logos');
const { Game } = require('./lib/game');
const sounds = require('./lib/sounds');
const { TikTokManager, sanitizeUsername } = require('./lib/tiktok');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const app = express();
const server = http.createServer(app);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ── Uploads (mémoire, 8 Mo max) ─────────────────────────────────────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

// ── Moteur de jeu + TikTok ──────────────────────────────────────────────────
const game = new Game({ logos, store });
const tiktok = new TikTokManager();

const wss = new WebSocketServer({ server, path: '/ws' });

function buildState(role) {
  const settings = store.settings;
  const state = {
    role,
    ...game.getGameState(role),
    settings: {
      roundDuration: settings.roundDuration,
      nextDelay: settings.nextDelay,
      autoNext: settings.autoNext,
      boostPerDiamond: settings.boostPerDiamond,
      startPixel: settings.startPixel,
      showChat: settings.showChat,
      showGiftBoard: settings.showGiftBoard,
      showGuessBoard: settings.showGuessBoard,
      background: settings.background,
      masterVolume: settings.masterVolume,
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

let broadcastQueued = false;
function scheduleBroadcast() {
  if (broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    broadcastState();
  });
}

function broadcastState() {
  if (!wss.clients.size) return;
  let pub = null;
  let ctrl = null;
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;
    if (ws.role === 'control') {
      if (!ctrl) ctrl = JSON.stringify({ type: 'state', ...buildState('control') });
      ws.send(ctrl);
    } else {
      if (!pub) pub = JSON.stringify({ type: 'state', ...buildState('overlay') });
      ws.send(pub);
    }
  }
}

function broadcastEvent(event) {
  const payload = JSON.stringify({ type: 'event', event: { ...event, serverNow: Date.now() } });
  for (const ws of wss.clients) {
    if (ws.readyState === 1) {
      try { ws.send(payload); } catch { /* ignore */ }
    }
  }
}

function sendStateTo(ws) {
  if (ws.readyState !== 1) return;
  try { ws.send(JSON.stringify({ type: 'state', ...buildState(ws.role) })); } catch { /* ignore */ }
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
  sendStateTo(ws);
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch { /* ignore */ } continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000);

// ── Boucle de jeu ───────────────────────────────────────────────────────────
setInterval(() => {
  try { game.tick(); } catch (err) { console.error('[game] tick:', err); }
}, 250);

setInterval(() => {
  if (wss.clients.size) broadcastState();
}, 400);

game.on('change', scheduleBroadcast);
game.on('event', event => broadcastEvent(event));

// ── Événements TikTok → jeu ─────────────────────────────────────────────────
tiktok.on('status', () => scheduleBroadcast());
tiktok.on('chat', ({ user, comment }) => game.handleChat({ user, comment, source: 'tiktok' }));
tiktok.on('gift', gift => game.handleGift(gift));
tiktok.on('like', count => game.handleLike(count));
tiktok.on('viewers', n => game.setViewers(n));

// ── Réglages ────────────────────────────────────────────────────────────────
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

// ── Aides sons ──────────────────────────────────────────────────────────────
function getSoundTarget(target) {
  const t = String(target || '');
  if (t === 'win') return store.settings.sounds.win;
  const m = /^tier([0-3])$/.exec(t);
  if (m) return store.settings.sounds.tiers[Number(m[1])] || null;
  return null;
}

function removeSoundFile(filename) {
  if (!filename) return;
  try { fs.unlinkSync(path.join(DIRS.sounds, path.basename(filename))); } catch { /* ignore */ }
}

const AUDIO_EXT_BY_MIME = {
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
  'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac',
  'audio/webm': '.webm', 'video/mp4': '.m4a', 'video/webm': '.webm',
};
const ALLOWED_AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm']);
const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

function extOf(filename) {
  return path.extname(String(filename || '')).toLowerCase();
}

// ── API ─────────────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ ok: true, time: Date.now() }));

app.get('/api/state', (req, res) => {
  const role = req.query.role === 'control' ? 'control' : 'overlay';
  res.json(buildState(role));
});

app.post('/api/connect', async (req, res) => {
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
});

app.post('/api/disconnect', async (req, res) => {
  try { await tiktok.disconnect(); } catch { /* ignore */ }
  res.json({ ok: true, status: tiktok.snapshot() });
});

app.post('/api/game/next', (req, res) => {
  const logo = game.nextRound();
  res.json({ ok: true, round: game.round, logo: logo ? { id: logo.id, name: logo.name } : null });
});

app.post('/api/game/reveal', (req, res) => {
  const ok = game.revealManual();
  res.json({ ok, answer: game.current ? game.current.name : null });
});

app.post('/api/game/pause', (req, res) => {
  const paused = game.setPaused(req.body && req.body.paused !== undefined ? req.body.paused : undefined);
  res.json({ ok: true, paused });
});

app.post('/api/settings', (req, res) => {
  const settings = updateSettings(req.body || {});
  res.json({ ok: true, settings: {
    roundDuration: settings.roundDuration, nextDelay: settings.nextDelay, autoNext: settings.autoNext,
    boostPerDiamond: settings.boostPerDiamond, startPixel: settings.startPixel,
    showChat: settings.showChat, showGiftBoard: settings.showGiftBoard, showGuessBoard: settings.showGuessBoard,
    background: settings.background, masterVolume: settings.masterVolume,
  } });
});

app.post('/api/leaderboards/reset', (req, res) => {
  const which = (req.body && req.body.which) || 'all';
  game.resetLeaderboard(which);
  res.json({ ok: true });
});

app.post('/api/simulate/guess', (req, res) => {
  const { username, message } = req.body || {};
  if (!message) return res.status(400).json({ error: 'Message vide' });
  const name = String(username || 'Testeur').trim().slice(0, 30) || 'Testeur';
  const result = game.handleChat({
    user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
    comment: String(message),
    source: 'sim',
  });
  res.json({ ok: true, ...result });
});

app.post('/api/simulate/gift', (req, res) => {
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
});

// ── Logos ───────────────────────────────────────────────────────────────────
app.get('/api/logos', (req, res) => {
  res.json({ ...logos.stats(), custom: store.customLogos });
});

app.post('/api/logos/custom', upload.single('image'), (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Le nom du logo doit faire au moins 2 caractères.' });
  const aliases = String(body.aliases || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean).slice(0, 20);
  let imageUrl = String(body.imageUrl || '').trim();
  const file = req.file;
  if (imageUrl && !/^https?:\/\//i.test(imageUrl)) return res.status(400).json({ error: "L'URL de l'image doit commencer par http(s)://" });
  if (file) {
    const ext = extOf(file.originalname) || AUDIO_EXT_BY_MIME[file.mimetype] || '';
    if (!ALLOWED_IMAGE_EXT.has(ext)) return res.status(400).json({ error: 'Format image accepté : png, jpg, webp, gif, svg.' });
    if (!String(file.mimetype || '').startsWith('image/') && ext !== '.svg') return res.status(400).json({ error: 'Fichier image invalide.' });
    const entry = logos.addCustom({ name, aliases, imageUrl: '', fileBuffer: file.buffer, fileExt: ext });
    return res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
  }
  if (!imageUrl) return res.status(400).json({ error: 'Ajoute une image (fichier ou URL).' });
  const entry = logos.addCustom({ name, aliases, imageUrl });
  res.json({ ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } });
});

app.delete('/api/logos/custom/:id', (req, res) => {
  const ok = logos.removeCustom(String(req.params.id || ''));
  if (!ok) return res.status(404).json({ error: 'Logo introuvable (seuls les logos personnalisés peuvent être supprimés).' });
  scheduleBroadcast();
  res.json({ ok: true });
});

app.get('/api/logo-image/:id', async (req, res) => {
  try {
    const img = await logos.getImage(String(req.params.id || ''));
    if (!img) return res.status(404).json({ error: 'Logo introuvable' });
    res.set('Content-Type', img.contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(img.buffer);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Erreur image' });
  }
});

// ── Sons ────────────────────────────────────────────────────────────────────
app.post('/api/sounds/upload', upload.single('audio'), (req, res) => {
  const target = getSoundTarget(req.body && req.body.target);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Aucun fichier audio reçu' });
  let ext = extOf(file.originalname);
  if (!ALLOWED_AUDIO_EXT.has(ext)) ext = AUDIO_EXT_BY_MIME[file.mimetype] || '';
  if (!ext) return res.status(400).json({ error: 'Format audio accepté : mp3, wav, ogg, m4a, aac, flac.' });
  const filename = 'snd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7) + ext;
  fs.writeFileSync(path.join(DIRS.sounds, filename), file.buffer);
  removeSoundFile(target.file);
  target.file = filename;
  target.url = '';
  persistSettings();
  res.json({ ok: true, target: req.body.target, file: filename });
});

app.post('/api/sounds/url', async (req, res) => {
  const body = req.body || {};
  const target = getSoundTarget(body.target);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  const raw = String(body.url || '').trim();
  if (!raw) return res.status(400).json({ error: 'Colle un lien MyInstant ou un lien .mp3' });
  try {
    const resolved = await sounds.resolveSoundUrl(raw);
    removeSoundFile(target.file);
    target.file = '';
    target.url = resolved;
    persistSettings();
    res.json({ ok: true, target: body.target, url: resolved });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Lien audio invalide' });
  }
});

app.post('/api/sounds/reset', (req, res) => {
  const body = req.body || {};
  const target = getSoundTarget(body.target);
  if (!target) return res.status(400).json({ error: 'Cible audio invalide' });
  removeSoundFile(target.file);
  target.file = '';
  target.url = '';
  persistSettings();
  res.json({ ok: true });
});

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

app.use('/sounds', express.static(DIRS.sounds, { maxAge: '7d', fallthrough: true }));

// ── Pages & statiques ───────────────────────────────────────────────────────
app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: 0 }));
app.get(['/overlay', '/overlay/'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'overlay.html')));
app.get(['/control', '/control/'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'control.html')));

app.use('/api', (req, res) => res.status(404).json({ error: 'Route API introuvable' }));

// Gestion des erreurs (upload, JSON, etc.)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop volumineux (8 Mo maximum).' : 'Erreur upload : ' + err.message });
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

server.listen(PORT, () => {
  console.log(`\n🎯 Devine le Logo LIVE — serveur prêt`);
  console.log(`   Site / Studio : http://localhost:${PORT}/control`);
  console.log(`   Overlay LIVE  : http://localhost:${PORT}/overlay`);
  console.log(`   Accueil       : http://localhost:${PORT}/\n`);
  try { game.nextRound(); } catch (err) { console.error('[game] démarrage:', err); }
  logos.startPrewarm();
});

process.on('unhandledRejection', err => { console.warn('[unhandledRejection]', (err && err.message) || err); });
process.on('uncaughtException', err => { console.error('[uncaughtException]', err); });
