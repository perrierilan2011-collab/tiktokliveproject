'use strict';

const Redis = require('ioredis');
const { KEYS } = require('./redis-keys');

// L'intégration Vercel / Upstash préfixe les variables avec le « Connection
// Name » choisi dans le tableau de bord (ex. STORAGE_KV_URL, STORAGE_KV_REST_API_URL).
// On accepte donc les noms exacts ET les variantes préfixées.
const TCP_SUFFIXES = ['REDIS_URL', 'KV_URL', 'UPSTASH_REDIS_URL', 'UPSTASH_REDIS_TCP_URL'];
const REST_URL_SUFFIXES = ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL', 'REDIS_REST_URL'];
const REST_TOKEN_SUFFIXES = ['KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN', 'REDIS_REST_TOKEN'];

/** Clés d'environnement correspondant aux suffixes, noms exacts d'abord. */
function matchingEnvKeys(env, suffixes) {
  const keys = Object.keys(env || {});
  const exact = [];
  const prefixed = [];
  for (const suffix of suffixes) {
    if (Object.prototype.hasOwnProperty.call(env, suffix)) exact.push(suffix);
    for (const key of keys) {
      if (key.endsWith('_' + suffix) && !exact.includes(key) && !prefixed.includes(key)) {
        prefixed.push(key);
      }
    }
  }
  return [...exact, ...prefixed];
}

/** URL TCP Redis fournie par l'intégration Upstash / Vercel Marketplace. */
function getRedisUrl(env = process.env) {
  for (const key of matchingEnvKeys(env, TCP_SUFFIXES)) {
    const v = String(env[key] || '').trim();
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
  const hasUrl = matchingEnvKeys(env, REST_URL_SUFFIXES)
    .some(key => !!String(env[key] || '').trim());
  const hasToken = matchingEnvKeys(env, REST_TOKEN_SUFFIXES)
    .some(key => !!String(env[key] || '').trim());
  return hasUrl && hasToken;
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

module.exports = {
  Redis, KEYS, getRedisUrl, hasRedisConfig, hasRestOnlyConfig, createRedisClient,
  matchingEnvKeys, TCP_SUFFIXES, REST_URL_SUFFIXES, REST_TOKEN_SUFFIXES,
};
