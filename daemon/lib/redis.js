'use strict';

const Redis = require('ioredis');
const { KEYS } = require('./redis-keys');

/** URL TCP Redis fournie par l'intégration Upstash / Vercel Marketplace. */
function getRedisUrl(env = process.env) {
  const names = ['REDIS_URL', 'KV_URL', 'UPSTASH_REDIS_URL', 'UPSTASH_REDIS_TCP_URL'];
  for (const name of names) {
    const v = String(env[name] || '').trim();
    if (v && /^rediss?:\/\//i.test(v)) return v;
  }
  return '';
}

function hasRedisConfig(env = process.env) {
  return !!getRedisUrl(env);
}

/** Indique si seules les variables REST Upstash sont présentes (sans URL TCP). */
function hasRestOnlyConfig(env = process.env) {
  if (hasRedisConfig(env)) return false;
  return !!(String(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').trim() &&
    String(env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '').trim());
}

/**
 * Crée un client ioredis. Ne lève jamais d'exception non gérée : les erreurs
 * réseau sont émises sur 'error' (écouté ici) et les commandes échouent après
 * `maxRetriesPerRequest`.
 */
function createRedisClient(opts = {}) {
  const url = opts.url || getRedisUrl();
  if (!url) throw new Error('Redis non configuré (REDIS_URL / KV_URL manquant)');
  const client = new Redis(url, {
    maxRetriesPerRequest: opts.maxRetriesPerRequest == null ? 2 : opts.maxRetriesPerRequest,
    connectTimeout: opts.connectTimeout == null ? 8000 : opts.connectTimeout,
    enableReadyCheck: true,
    enableOfflineQueue: opts.enableOfflineQueue !== false,
    lazyConnect: !!opts.lazyConnect,
    autoResubscribe: opts.autoResubscribe !== false,
    retryStrategy(times) {
      if (opts.noRetry) return null;
      return Math.min(300 + times * 400, 4000);
    },
    reconnectOnError(err) {
      const msg = String((err && err.message) || '');
      return /READONLY|ECONNRESET|ETIMEDOUT|ECONNREFUSED|Connection is closed/i.test(msg);
    },
  });
  let lastErrLog = 0;
  client.on('error', err => {
    const now = Date.now();
    if (now - lastErrLog > 15000) {
      lastErrLog = now;
      console.warn('[redis] ' + ((err && err.message) || err));
    }
  });
  return client;
}

module.exports = { Redis, KEYS, getRedisUrl, hasRedisConfig, hasRestOnlyConfig, createRedisClient };
