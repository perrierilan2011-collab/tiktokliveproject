'use strict';

const dns = require('dns').promises;
const net = require('net');

/** Normalise une chaîne : minuscules, sans accents, ponctuation → espaces. */
function normalize(str) {
  return String(str == null ? '' : str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugify(str) {
  return normalize(str).replace(/ /g, '-') || 'item';
}

function clamp(n, min, max) {
  const x = Number(n);
  if (!Number.isFinite(x)) return min;
  return Math.min(max, Math.max(min, x));
}

function toInt(n, fallback = 0) {
  const x = parseInt(n, 10);
  return Number.isFinite(x) ? x : fallback;
}

function safeJsonParse(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Vérifie qu'une URL http(s) ne pointe pas vers le réseau local (anti-SSRF basique). */
async function assertPublicUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('URL invalide'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Seules les URL http(s) sont acceptées');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Adresse locale refusée');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Adresse IP privée refusée');
    return u;
  }
  let addrs = [];
  try {
    addrs = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error('Nom de domaine introuvable');
  }
  if (!addrs.length) throw new Error('Nom de domaine introuvable');
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new Error('Adresse IP privée refusée');
  }
  return u;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  const low = ip.toLowerCase();
  return low === '::1' || low === '::' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80') || low.startsWith('::ffff:127.') || low.startsWith('::ffff:10.') || low.startsWith('::ffff:192.168.');
}

/** Fetch avec timeout, renvoie { ok, status, contentType, buffer } sans lever d'exception réseau. */
async function fetchBuffer(url, { timeout = 7000, headers = {}, maxBytes = 8 * 1024 * 1024 } = {}) {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', ...headers },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) return { ok: false, status: res.status, contentType: res.headers.get('content-type') || '', buffer: null };
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) return { ok: false, status: 413, contentType: '', buffer: null };
    return { ok: true, status: res.status, contentType: res.headers.get('content-type') || '', buffer: Buffer.from(ab), finalUrl: res.url };
  } catch (err) {
    return { ok: false, status: 0, contentType: '', buffer: null, error: err.message };
  }
}

/** Détecte les dimensions d'une image (PNG / ICO principalement). */
function imageDimensions(buf, contentType = '') {
  if (!buf || buf.length < 8) return { width: 0, height: 0, kind: 'unknown' };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), kind: 'png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) return { width: 0, height: 0, kind: 'jpeg' };
  if ((buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46)) return { width: 0, height: 0, kind: 'gif' };
  const head = buf.slice(0, 512).toString('utf8').trim().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml') || (contentType || '').includes('svg')) return { width: 512, height: 512, kind: 'svg' };
  if (buf.length >= 22 && buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1) {
    const w = buf[6] || 256; const h = buf[7] || 256;
    return { width: w, height: h, kind: 'ico' };
  }
  return { width: 0, height: 0, kind: 'unknown' };
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function nowMs() { return Date.now(); }

module.exports = {
  normalize, slugify, clamp, toInt, safeJsonParse, escapeHtml,
  assertPublicUrl, isPrivateIp, fetchBuffer, imageDimensions, formatDuration, nowMs,
};
