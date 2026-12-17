'use strict';

// Stockage des fichiers importés (images de logos personnalisés, sons).
// - En local : simples fichiers dans data/uploads et data/sounds.
// - Sur Vercel : blobs bruts dans Redis (dtl:blob:<fichier>), car le disque
//   des fonctions et du daemon est éphémère et non partagé.

const fs = require('fs');
const path = require('path');
const { KEYS } = require('./redis-keys');

let dirs = { uploads: '', sounds: '' };
let redis = null;
let memCache = new Map(); // nom -> { buffer, ts } (petit cache mémoire par instance)
const MEM_MAX_ENTRIES = 24;
const MEM_MAX_BYTES = 40 * 1024 * 1024;
const PREFIX = KEYS.blobPrefix;

function configure(next = {}) {
  dirs = {
    uploads: next.uploads || dirs.uploads,
    sounds: next.sounds || dirs.sounds,
  };
}

function attachRedis(client) {
  redis = client || null;
  memCache = new Map();
}

function hasRedis() {
  return !!redis;
}

function safeName(name) {
  return path.basename(String(name || ''));
}

function blobKey(name) {
  return PREFIX + safeName(name);
}

function memGet(name) {
  const entry = memCache.get(name);
  if (!entry) return null;
  // petit LRU : remettre en tête
  memCache.delete(name);
  memCache.set(name, entry);
  return entry.buffer;
}

function memSet(name, buffer) {
  if (!buffer || buffer.length > MEM_MAX_BYTES) return;
  memCache.set(name, { buffer, ts: Date.now() });
  let total = 0;
  for (const e of memCache.values()) total += e.buffer.length;
  while (memCache.size > MEM_MAX_ENTRIES || total > MEM_MAX_BYTES) {
    const first = memCache.keys().next().value;
    if (first === undefined || first === name) break;
    const old = memCache.get(first);
    memCache.delete(first);
    total -= old ? old.buffer.length : 0;
  }
}

async function putBlob(name, buffer) {
  const safe = safeName(name);
  if (!safe) throw new Error('Nom de fichier invalide');
  if (redis) {
    await redis.set(blobKey(safe), buffer);
    memSet(safe, buffer);
    return;
  }
  const isSound = /^snd-/.test(safe);
  const dir = isSound ? dirs.sounds : dirs.uploads;
  if (!dir) throw new Error('Dossier de stockage non configuré');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, safe), buffer);
  memSet(safe, buffer);
}

async function getBlob(name) {
  const safe = safeName(name);
  if (!safe) return null;
  const cached = memGet(safe);
  if (cached) return cached;
  if (redis) {
    const raw = await redis.getBuffer(blobKey(safe));
    if (!raw || !raw.length) return null;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    memSet(safe, buf);
    return buf;
  }
  // local : chercher dans uploads puis sounds
  const candidates = [path.join(dirs.uploads || '', safe), path.join(dirs.sounds || '', safe)];
  for (const file of candidates) {
    if (!file) continue;
    try {
      const buf = fs.readFileSync(file);
      if (buf.length) { memSet(safe, buf); return buf; }
    } catch { /* suivant */ }
  }
  return null;
}

async function removeBlob(name) {
  const safe = safeName(name);
  if (!safe) return;
  memCache.delete(safe);
  if (redis) {
    try { await redis.del(blobKey(safe)); } catch { /* ignore */ }
    return;
  }
  for (const dir of [dirs.uploads, dirs.sounds]) {
    if (!dir) continue;
    try { fs.unlinkSync(path.join(dir, safe)); } catch { /* ignore */ }
  }
}

/** Retire une entrée du cache mémoire local (sans toucher à Redis). */
function evict(name) {
  memCache.delete(safeName(name));
}

/** Réinitialise le cache mémoire (utile pour les tests). */
function resetCache() {
  memCache = new Map();
}

module.exports = {
  configure, attachRedis, hasRedis, putBlob, getBlob, removeBlob, evict,
  blobKey, safeName, resetCache,
};
