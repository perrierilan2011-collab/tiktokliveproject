'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Daemon « engine » (Vercel Daemon) — moteur du jeu + connexion TikTok LIVE.
//
// C'est le seul processus permanent : il possède l'état du jeu en mémoire,
// se connecte à TikTok (tiktok-live-connector), publie l'état dans Redis
// (clé dtl:state + canal dtl:live) et exécute les commandes envoyées par les
// fonctions Vercel sur le canal dtl:cmd. Les réponses sont déposées dans
// dtl:reply:<id>. Un heartbeat (dtl:heartbeat) signale qu'il est en ligne.
// ─────────────────────────────────────────────────────────────────────────────

const path = require('path');
const os = require('os');

const { store, sanitizeSettings } = require('./lib/store');
const blobstore = require('./lib/blobstore');
const { KEYS, getRedisUrl, hasRestOnlyConfig, createRedisClient } = require('./lib/redis');
const { EventLog } = require('./lib/event-log');
const { buildState } = require('./lib/state');
const { sanitizeUsername } = require('./lib/usernames');

const STARTED_AT = Date.now();
const HEARTBEAT_INTERVAL_MS = 30000;   // heartbeat : 2 commandes/minute, détection de panne ≤ 90 s
const HEARTBEAT_TTL_SEC = 90;
const MIN_PUBLISH_INTERVAL_MS = 2000;  // coalescence des publications (chat rapide…) : ~2 commandes Redis max / 2 s
const IMMEDIATE_PUBLISH_GAP_MS = 300;  // événements (cadeau, gagnant, manche) et commandes
const TICK_MS = 250;
const REPLY_TTL_SEC = 60;

const SETTINGS_PUBLIC_KEYS = [
  'roundDuration', 'nextDelay', 'autoNext', 'boostPerDiamond', 'startPixel',
  'showChat', 'showGiftBoard', 'showGuessBoard', 'background', 'masterVolume',
];

function log(...args) { console.log('[daemon]', ...args); }
function warn(...args) { console.warn('[daemon]', ...args); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function publicSettings(settings) {
  const out = {};
  for (const k of SETTINGS_PUBLIC_KEYS) out[k] = settings[k];
  return out;
}

function waitReady(client, timeoutMs) {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onReady = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => {
      client.off('ready', onReady);
      reject(new Error('Connexion à Redis trop lente (' + timeoutMs + ' ms)'));
    }, timeoutMs);
    client.once('ready', onReady);
  });
}

async function main() {
  const redisUrl = getRedisUrl();
  if (!redisUrl) {
    if (hasRestOnlyConfig()) {
      console.error('[daemon] Seules les variables REST Upstash sont présentes. Il faut l’URL TCP Redis (REDIS_URL ou KV_URL, ou leur variante préfixée, ex. STORAGE_REDIS_URL) pour le daemon.');
    } else {
      console.error('[daemon] REDIS_URL / KV_URL manquant (ou variante préfixée, ex. STORAGE_REDIS_URL). Ajoute l’intégration Upstash for Redis à ton projet Vercel.');
    }
    process.exit(1);
  }

  const redis = createRedisClient({ maxRetriesPerRequest: 3 });
  const sub = createRedisClient({ maxRetriesPerRequest: null });
  let shuttingDown = false;
  let tickTimer = null;
  let heartbeatTimer = null;

  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('arrêt demandé (' + signal + ')');
    clearInterval(tickTimer);
    clearInterval(heartbeatTimer);
    try { await Promise.race([tiktok.disconnect(), sleep(1500)]); } catch { /* ignore */ }
    try { if (game) game.flushSaves(); } catch { /* ignore */ }
    try { await store.flush(); } catch { /* ignore */ }
    try { await redis.set(KEYS.heartbeat, JSON.stringify({ online: false, at: Date.now() }), 'EX', 20); } catch { /* ignore */ }
    try { sub.disconnect(); } catch { /* ignore */ }
    try { redis.disconnect(); } catch { /* ignore */ }
    setTimeout(() => process.exit(0), 150);
  };

  await waitReady(redis, 20000);
  blobstore.attachRedis(redis);
  await store.attachRedis(redis);

  // Modules moteur chargés APRÈS l'hydratation Redis (logos lit store.customLogos à l'import)
  const logos = require('./lib/logos');
  const { Game } = require('./lib/game');
  const { TikTokManager } = require('./lib/tiktok');

  const game = new Game({ logos, store });
  const tiktok = new TikTokManager();
  tiktok.autoReconnect = store.settings.tiktok.autoReconnect;
  const eventLog = new EventLog({ maxAgeMs: 30000, maxItems: 40 });

  // ── Construction / publication de l'état ──────────────────────────────────
  function buildPayload() {
    const now = Date.now();
    const events = eventLog.recent(now);
    return {
      v: 1,
      at: now,
      overlay: buildState({ role: 'overlay', game, store, tiktok, logos, events }),
      control: buildState({ role: 'control', game, store, tiktok, logos, events }),
    };
  }

  let publishTimer = null;
  let lastPublishAt = 0;

  async function publishNow() {
    if (publishTimer) { clearTimeout(publishTimer); publishTimer = null; }
    if (shuttingDown) return;
    lastPublishAt = Date.now();
    let json;
    try {
      json = JSON.stringify(buildPayload());
    } catch (err) {
      warn('sérialisation état impossible :', err.message);
      return;
    }
    try {
      const res = await redis.pipeline()
        .set(KEYS.state, json)
        .publish(KEYS.liveChannel, json)
        .exec();
      const err = res && res.find(r => r && r[0]);
      if (err) warn('publication Redis :', err[0].message || err[0]);
    } catch (err) {
      warn('publication état impossible :', (err && err.message) || err);
    }
  }

  function schedulePublish(immediate = false) {
    if (shuttingDown) return;
    if (publishTimer) return;
    const since = Date.now() - lastPublishAt;
    const minGap = immediate ? IMMEDIATE_PUBLISH_GAP_MS : MIN_PUBLISH_INTERVAL_MS;
    const wait = Math.max(0, minGap - since);
    publishTimer = setTimeout(() => { publishNow(); }, wait);
  }

  // ── Réglages ──────────────────────────────────────────────────────────────
  function applySettingsPatch(patch = {}) {
    const current = store.settings;
    const next = JSON.parse(JSON.stringify(current));
    for (const k of SETTINGS_PUBLIC_KEYS) {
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
    return store.settings;
  }

  function persistSoundSettings() {
    store.saveSettings();
    game.settings = store.settings;
    game.reanchor();
    return store.settings;
  }

  function getSoundTarget(target) {
    const t = String(target || '');
    if (t === 'win') return store.settings.sounds.win;
    const m = /^tier([0-3])$/.exec(t);
    if (m) return store.settings.sounds.tiers[Number(m[1])] || null;
    return null;
  }

  // ── Événements du jeu / TikTok ────────────────────────────────────────────
  game.on('event', evt => {
    eventLog.push(evt);
    schedulePublish(true);
  });
  game.on('change', () => schedulePublish(false));

  tiktok.on('status', () => schedulePublish(true));
  tiktok.on('chat', ({ user, comment }) => game.handleChat({ user, comment, source: 'tiktok' }));
  tiktok.on('gift', gift => game.handleGift(gift));
  tiktok.on('like', count => game.handleLike(count));
  tiktok.on('viewers', n => game.setViewers(n));

  // ── Commandes venues des fonctions Vercel ─────────────────────────────────
  async function execute(cmd, args) {
    switch (cmd) {
      case 'connect': {
        const name = sanitizeUsername(args.username);
        if (!name) return { ok: false, error: 'Entre ton pseudo TikTok (sans le @).' };
        const patch = { username: name, tiktok: {} };
        for (const k of ['apiKey', 'sessionId', 'ttTargetIdc', 'autoReconnect']) {
          if (args[k] !== undefined) patch.tiktok[k] = args[k];
        }
        const st = applySettingsPatch(patch);
        try {
          await tiktok.connect({
            username: name,
            apiKey: st.tiktok.apiKey,
            sessionId: st.tiktok.sessionId,
            ttTargetIdc: st.tiktok.ttTargetIdc,
            autoReconnect: st.tiktok.autoReconnect,
          });
          redis.set(KEYS.wantConnect, '1').catch(() => {});
          return { ok: true, status: tiktok.snapshot() };
        } catch (err) {
          return { ok: false, error: err.message || 'Connexion impossible', status: tiktok.snapshot() };
        }
      }
      case 'disconnect': {
        try { await tiktok.disconnect(); } catch { /* ignore */ }
        redis.set(KEYS.wantConnect, '0').catch(() => {});
        return { ok: true, status: tiktok.snapshot() };
      }
      case 'next': {
        const logo = game.nextRound();
        return { ok: true, round: game.round, logo: logo ? { id: logo.id, name: logo.name } : null };
      }
      case 'reveal': {
        const ok = game.revealManual();
        return { ok, answer: game.current ? game.current.name : null };
      }
      case 'pause': {
        const paused = game.setPaused(args.paused !== undefined ? args.paused : undefined);
        return { ok: true, paused };
      }
      case 'settings': {
        const settings = applySettingsPatch(args.patch || {});
        return { ok: true, settings: publicSettings(settings) };
      }
      case 'leaderboardsReset': {
        game.resetLeaderboard(args.which || 'all');
        return { ok: true };
      }
      case 'simulateGuess': {
        if (!args.message) return { ok: false, error: 'Message vide' };
        const name = String(args.username || 'Testeur').trim().slice(0, 30) || 'Testeur';
        const result = game.handleChat({
          user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
          comment: String(args.message),
          source: 'sim',
        });
        return { ok: true, ...result };
      }
      case 'simulateGift': {
        const name = String(args.username || 'Testeur').trim().slice(0, 30) || 'Testeur';
        const giftName = String(args.giftName || 'Rose').trim().slice(0, 40) || 'Rose';
        const diamonds = Number(args.diamonds);
        const count = Number(args.count) || 1;
        const result = game.handleGift({
          user: { uniqueId: name, nickname: name, avatar: '', userId: 'sim-' + name.toLowerCase() },
          giftName,
          diamonds: Number.isFinite(diamonds) ? Math.max(0, diamonds) : 1,
          count: Math.max(1, Math.min(9999, count)),
        });
        return { ok: true, ...result };
      }
      case 'addCustomLogo': {
        const name = String(args.name || '').trim();
        if (name.length < 2) return { ok: false, error: 'Le nom du logo doit faire au moins 2 caractères.' };
        const aliases = Array.isArray(args.aliases) ? args.aliases.map(a => String(a).trim()).filter(Boolean).slice(0, 20) : [];
        const file = args.file ? path.basename(String(args.file)) : '';
        const imageUrl = String(args.imageUrl || '').trim();
        const entry = logos.addCustom({
          id: args.id ? String(args.id) : undefined,
          name,
          aliases,
          file,
          imageUrl: file ? '' : imageUrl,
        });
        return { ok: true, logo: { id: entry.id, name: entry.name, aliases: entry.aliases, custom: true } };
      }
      case 'removeCustomLogo': {
        const ok = logos.removeCustom(String(args.id || ''));
        if (!ok) return { ok: false, error: 'Logo introuvable (seuls les logos personnalisés peuvent être supprimés).' };
        return { ok: true };
      }
      case 'setSoundFile': {
        const target = getSoundTarget(args.target);
        if (!target) return { ok: false, error: 'Cible audio invalide' };
        const file = path.basename(String(args.file || ''));
        if (!file) return { ok: false, error: 'Fichier audio manquant' };
        const old = target.file;
        target.file = file;
        target.url = '';
        persistSoundSettings();
        if (old && old !== file) blobstore.removeBlob(old).catch(() => {});
        return { ok: true, target: args.target, file, oldFile: old && old !== file ? old : '' };
      }
      case 'setSoundUrl': {
        const target = getSoundTarget(args.target);
        if (!target) return { ok: false, error: 'Cible audio invalide' };
        const url = String(args.url || '').trim();
        if (!url) return { ok: false, error: 'URL audio manquante' };
        const old = target.file;
        target.file = '';
        target.url = url;
        persistSoundSettings();
        if (old) blobstore.removeBlob(old).catch(() => {});
        return { ok: true, target: args.target, url, oldFile: old || '' };
      }
      case 'resetSound': {
        const target = getSoundTarget(args.target);
        if (!target) return { ok: false, error: 'Cible audio invalide' };
        const old = target.file;
        target.file = '';
        target.url = '';
        persistSoundSettings();
        if (old) blobstore.removeBlob(old).catch(() => {});
        return { ok: true, oldFile: old || '' };
      }
      case 'ping':
        return { ok: true, pong: Date.now() };
      default:
        return { ok: false, error: 'Commande inconnue : ' + cmd };
    }
  }

  async function handleCommand(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || !msg.id || !msg.cmd) return;
    let reply;
    try {
      reply = await execute(msg.cmd, (msg.args && typeof msg.args === 'object') ? msg.args : {});
    } catch (err) {
      warn('commande ' + msg.cmd + ' :', (err && err.stack) || err);
      reply = { ok: false, error: (err && err.message) || 'Erreur du moteur' };
    }
    // Publie l'état à jour AVANT d'écrire la réponse : quand la fonction Vercel
    // renvoie la réponse HTTP au client, Redis contient déjà le nouvel état et
    // les réglages/logos persistants sont enregistrés.
    try { await store.flush(); } catch { /* ignore */ }
    if (msg.cmd !== 'ping') {
      try { await publishNow(); } catch (err) { warn('publication commande :', (err && err.message) || err); }
    }
    try {
      await redis.set(KEYS.replyPrefix + msg.id, JSON.stringify(reply), 'EX', REPLY_TTL_SEC);
    } catch (err) {
      warn('écriture réponse impossible :', (err && err.message) || err);
    }
  }

  // ── Heartbeat ─────────────────────────────────────────────────────────────
  async function heartbeat() {
    if (shuttingDown) return;
    const info = {
      at: Date.now(),
      startedAt: STARTED_AT,
      region: process.env.VERCEL_REGION || 'local',
      pid: process.pid,
      host: os.hostname(),
      deployment: process.env.VERCEL_DEPLOYMENT_ID || '',
      env: process.env.VERCEL_ENV || '',
    };
    try {
      await redis.set(KEYS.heartbeat, JSON.stringify(info), 'EX', HEARTBEAT_TTL_SEC);
    } catch (err) {
      warn('heartbeat impossible :', (err && err.message) || err);
    }
  }

  // ── Boucle de jeu ─────────────────────────────────────────────────────────
  tickTimer = setInterval(() => {
    if (shuttingDown) return;
    try {
      const changed = game.tick();
      if (changed) schedulePublish(false);
    } catch (err) {
      warn('tick :', (err && err.stack) || err);
    }
  }, TICK_MS);

  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);

  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  process.on('SIGINT', () => { shutdown('SIGINT'); });

  // Abonnement aux commandes (connexion dédiée)
  await sub.subscribe(KEYS.cmdChannel);
  sub.on('message', (channel, message) => {
    if (channel !== KEYS.cmdChannel || shuttingDown) return;
    handleCommand(message).catch(err => warn('commande :', (err && err.message) || err));
  });
  sub.on('error', err => warn('redis (sub) :', (err && err.message) || err));

  // Premier état + heartbeat immédiats
  await heartbeat();
  try { game.nextRound(); } catch (err) { warn('manche de démarrage :', (err && err.stack) || err); }
  lastPublishAt = 0;
  await publishNow();

  log(`prêt (région ${process.env.VERCEL_REGION || 'local'}, ${logos.stats().builtinCount} logos, ${logos.stats().customCount} perso, PID ${process.pid})`);

  // Reprise de la connexion TikTok après un redémarrage/redéploiement du daemon
  try {
    const wanted = await redis.get(KEYS.wantConnect);
    const name = sanitizeUsername(store.settings.username);
    if (wanted === '1' && name) {
      log('reconnexion automatique au live TikTok de @' + name + '…');
      tiktok.connect({
        username: name,
        apiKey: store.settings.tiktok.apiKey,
        sessionId: store.settings.tiktok.sessionId,
        ttTargetIdc: store.settings.tiktok.ttTargetIdc,
        autoReconnect: store.settings.tiktok.autoReconnect,
      }).catch(err => warn('reconnexion TikTok :', (err && err.message) || err));
    }
  } catch (err) {
    warn('lecture want-connect :', (err && err.message) || err);
  }
}

main().catch(err => {
  console.error('[daemon] erreur fatale :', (err && err.stack) || err);
  process.exit(1);
});

process.on('unhandledRejection', err => { console.warn('[daemon] unhandledRejection', (err && err.message) || err); });
process.on('uncaughtException', err => { console.error('[daemon] uncaughtException', (err && err.stack) || err); });
