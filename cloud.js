'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Couche « cloud » du mode Vercel (fonctions serverless Express + WebSocket).
//
// Les fonctions Vercel sont stateless : tout l'état vient de Redis (Upstash),
// publié par le daemon « engine ». Les actions du studio sont envoyées au
// daemon par pub/sub Redis (dtl:cmd) avec réponse déposée dans dtl:reply:<id>.
// Les fichiers importés (images, sons) sont stockés dans Redis (dtl:blob:*).
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const {
  KEYS, getRedisUrl, hasRestOnlyConfig, createRedisClient,
} = require('./daemon/lib/redis');
const blobstore = require('./daemon/lib/blobstore');
const { refreshStateForSend } = require('./daemon/lib/state');
const logos = require('./daemon/lib/logos');

class CloudError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.name = 'CloudError';
    this.status = status;
  }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CloudError(message || 'Délai dépassé', 504)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

let client = null;
let clientError = null;

function configProblem() {
  if (getRedisUrl()) return null;
  if (hasRestOnlyConfig()) {
    return {
      code: 'rest-only',
      message: "Variables Redis incomplètes : seules les clés REST Upstash sont présentes. Il faut l'URL TCP Redis (REDIS_URL ou KV_URL, ou leur variante préfixée par le nom de connexion, ex. STORAGE_REDIS_URL) fournie par l'intégration Upstash for Redis de Vercel.",
    };
  }
  return {
    code: 'missing',
    message: "Stockage Redis non configuré. Ajoute l'intégration « Upstash for Redis » à ton projet Vercel (onglet Storage / Marketplace), puis redéploie en production.",
  };
}

function isConfigured() {
  return !configProblem();
}

function getRedis() {
  const problem = configProblem();
  if (problem) throw new CloudError(problem.message, 503);
  if (!client) {
    clientError = null;
    client = createRedisClient({ maxRetriesPerRequest: 1, connectTimeout: 4000 });
    client.on('error', err => { clientError = (err && err.message) || String(err); });
    client.on('ready', () => { clientError = null; });
    blobstore.attachRedis(client);
  }
  return client;
}

async function redisCall(fn, timeoutMs = 6000) {
  let redis;
  try {
    redis = getRedis();
  } catch (err) {
    if (err instanceof CloudError) throw err;
    throw new CloudError("Impossible de se connecter à Redis : " + ((err && err.message) || err), 503);
  }
  try {
    return await withTimeout(fn(redis), timeoutMs, "Redis (Upstash) ne répond pas. Vérifie l'intégration Redis dans Vercel.");
  } catch (err) {
    if (err instanceof CloudError) throw err;
    const msg = String((err && err.message) || err);
    if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|Connection is closed|max retries|Stream isn't writeable|connect/i.test(msg)) {
      throw new CloudError("Impossible de joindre Redis (Upstash) : " + msg, 503);
    }
    throw err;
  }
}

// ── État ─────────────────────────────────────────────────────────────────────
function parseState(raw) {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !data.overlay || !data.control) return null;
    return data;
  } catch {
    return null;
  }
}

/** Renvoie l'état complet { overlay, control } stocké par le daemon. */
async function readSnapshot() {
  const raw = await redisCall(r => r.get(KEYS.state));
  return parseState(raw);
}

/** État prêt à envoyer à un client (progression/block recalculés maintenant). */
async function readStateFor(role, fallbackSnapshot) {
  const payload = fallbackSnapshot || await readSnapshot();
  if (!payload) return null;
  const part = role === 'control' ? payload.control : payload.overlay;
  if (!part) return null;
  return refreshStateForSend(part, Date.now());
}

// ── Heartbeat / présence du daemon ───────────────────────────────────────────
let hbCache = { at: 0, value: null };

async function getEngineStatus({ force = false, maxAgeMs = 2000 } = {}) {
  const now = Date.now();
  if (!force && hbCache.value && now - hbCache.at < maxAgeMs) return hbCache.value;
  let value;
  try {
    const raw = await redisCall(r => r.get(KEYS.heartbeat), 3500);
    if (!raw) {
      value = { online: false, lastSeen: null, info: null };
    } else {
      let info = null;
      try { info = JSON.parse(raw); } catch { info = null; }
      const at = info && Number(info.at) ? Number(info.at) : null;
      const online = !!info && info.online !== false && (!at || now - at < 120000);
      value = { online, lastSeen: at, info: online ? info : null };
    }
  } catch (err) {
    value = { online: false, lastSeen: null, info: null, error: (err && err.message) || String(err) };
  }
  hbCache = { at: now, value };
  return value;
}

async function requireEngine() {
  const status = await getEngineStatus();
  if (!status.online) {
    if (status.error) throw new CloudError(status.error, 503);
    throw new CloudError(
      "Le moteur du jeu (daemon) est hors ligne. Vérifie que l'intégration Upstash Redis est ajoutée et que le déploiement est bien en production (les daemons ne tournent pas en preview).",
      503
    );
  }
  return status;
}

// ── Commandes vers le daemon ─────────────────────────────────────────────────
async function sendCommand(cmd, args = {}, opts = {}) {
  const redis = getRedis();
  await requireEngine();
  const id = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
  const payload = JSON.stringify({ id, cmd, args, ts: Date.now() });
  await redisCall(r => r.publish(KEYS.cmdChannel, payload));
  const replyKey = KEYS.replyPrefix + id;
  const timeoutMs = opts.timeoutMs == null ? 6500 : opts.timeoutMs;
  const deadline = Date.now() + timeoutMs;
  let delay = 50;
  while (Date.now() < deadline) {
    const raw = await redisCall(r => r.get(replyKey), 4000);
    if (raw != null) {
      try { return JSON.parse(raw); } catch { return { ok: false, error: 'Réponse illisible du moteur' }; }
    }
    await sleep(delay);
    delay = Math.min(delay + 25, 250);
  }
  throw new CloudError("Le moteur du jeu n'a pas répondu à temps. Réessaie dans un instant.", 504);
}

// ── Abonnement temps réel (dtl:live) ─────────────────────────────────────────
let subClient = null;
let subHandlers = null;
let subscribed = false;

function subscribeLive(handlers = {}) {
  subHandlers = handlers;
  if (subClient) return subClient;
  const problem = configProblem();
  if (problem) return null;
  subClient = createRedisClient({ maxRetriesPerRequest: null, connectTimeout: 4000 });
  subClient.on('message', (channel, message) => {
    if (channel !== KEYS.liveChannel) return;
    if (!subHandlers || !subHandlers.onPayload) return;
    const payload = parseState(message);
    if (payload) subHandlers.onPayload(payload);
  });
  subClient.on('ready', () => {
    if (!subscribed) {
      subscribed = true;
      subClient.subscribe(KEYS.liveChannel)
        .then(() => {
          if (subHandlers && subHandlers.onSubscribed) subHandlers.onSubscribed();
        })
        .catch(err => {
          subscribed = false;
          console.warn('[cloud] subscribe :', (err && err.message) || err);
        });
      return;
    }
    if (subHandlers && subHandlers.onSubscribed) subHandlers.onSubscribed();
  });
  subClient.on('error', err => {
    console.warn('[cloud] redis sub :', (err && err.message) || err);
  });
  return subClient;
}

// ── Blobs (fichiers importés dans Redis) ─────────────────────────────────────
async function blobPut(name, buffer) {
  getRedis();
  return blobstore.putBlob(name, buffer);
}

async function blobGet(name) {
  const problem = configProblem();
  if (problem) throw new CloudError(problem.message, 503);
  getRedis();
  return blobstore.getBlob(name);
}

async function blobRemove(name) {
  if (!isConfigured()) return;
  getRedis();
  return blobstore.removeBlob(name);
}

// ── Cache local des logos personnalisés (pour /api/logo-image/:id) ───────────
let customCache = { at: 0, list: [] };
const CUSTOM_TTL_MS = 15000;

async function getCustomLogos({ force = false } = {}) {
  const now = Date.now();
  if (!force && customCache.at && now - customCache.at < CUSTOM_TTL_MS) return customCache.list;
  let list = [];
  try {
    const raw = await redisCall(r => r.get(KEYS.customLogos), 4000);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed.filter(l => l && l.id && l.name);
    }
  } catch (err) {
    // si Redis est momentanément indisponible on garde le dernier cache connu
    if (customCache.at) return customCache.list;
    throw err;
  }
  customCache = { at: now, list };
  logos.setCustomLogos(list);
  return list;
}

function invalidateCustomLogos() {
  customCache = { at: 0, list: customCache.list };
}

// ── Santé ────────────────────────────────────────────────────────────────────
async function getHealth() {
  const time = Date.now();
  const problem = configProblem();
  const vercel = {
    env: process.env.VERCEL_ENV || 'unknown',
    region: process.env.VERCEL_REGION || '',
    deployment: process.env.VERCEL_DEPLOYMENT_ID || '',
  };
  if (problem) {
    return {
      ok: true, time, mode: 'vercel', vercel,
      redis: { configured: false, ok: false, error: problem.message, code: problem.code },
      engine: { online: false, lastSeen: null },
    };
  }
  let redisOk = false;
  let redisError = '';
  try {
    const res = await redisCall(r => r.ping(), 3000);
    redisOk = res === 'PONG';
  } catch (err) {
    redisError = (err && err.message) || String(err);
  }
  if (!redisOk) {
    return {
      ok: true, time, mode: 'vercel', vercel,
      redis: { configured: true, ok: false, error: redisError || 'Redis ne répond pas' },
      engine: { online: false, lastSeen: null },
    };
  }
  const engine = await getEngineStatus({ force: true });
  return {
    ok: true, time, mode: 'vercel', vercel,
    redis: { configured: true, ok: true },
    engine: {
      online: engine.online,
      lastSeen: engine.lastSeen,
      ageMs: engine.lastSeen ? Math.max(0, time - engine.lastSeen) : null,
      region: engine.info ? engine.info.region : null,
      startedAt: engine.info ? engine.info.startedAt : null,
    },
  };
}

module.exports = {
  CloudError, KEYS, isConfigured, configProblem, getRedis, redisCall,
  readSnapshot, readStateFor,
  getEngineStatus, requireEngine, sendCommand,
  subscribeLive,
  blobPut, blobGet, blobRemove,
  getCustomLogos, invalidateCustomLogos,
  getHealth,
};
