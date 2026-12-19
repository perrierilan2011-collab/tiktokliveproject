'use strict';

const { assertPublicUrl, fetchBuffer } = require('./util');

const TIER_RANGES = [
  { min: 1, max: 9, label: 'Petit cadeau' },
  { min: 10, max: 49, label: 'Cadeau moyen' },
  { min: 50, max: 199, label: 'Gros cadeau' },
  { min: 200, max: null, label: 'Cadeau légendaire' },
];

function tierForDiamonds(total) {
  const d = Number(total) || 0;
  for (let i = 0; i < TIER_RANGES.length; i++) {
    const r = TIER_RANGES[i];
    if (d >= r.min && (r.max == null || d <= r.max)) return i;
  }
  return 0;
}

/** Renvoie l'objet config {url,file,volume} pour une cible ('tier0'..'tier3' | 'win'). */
function getTargetConfig(settings, target) {
  if (!settings || !settings.sounds) return null;
  if (target === 'win') return settings.sounds.win;
  const m = /^tier([0-3])$/.exec(String(target || ''));
  if (m) return settings.sounds.tiers[Number(m[1])] || null;
  return null;
}

function resolveTargetForClient(cfg) {
  if (!cfg) return { src: null, volume: 0.85 };
  let src = null;
  if (cfg.file) src = '/sounds/' + encodeURIComponent(cfg.file);
  else if (cfg.url) src = '/api/sound-proxy?url=' + encodeURIComponent(cfg.url);
  return { src, volume: typeof cfg.volume === 'number' ? cfg.volume : 0.85 };
}

function buildResolvedSounds(settings) {
  const tiers = TIER_RANGES.map((range, i) => ({
    label: range.label,
    min: range.min,
    max: range.max,
    ...resolveTargetForClient(settings.sounds.tiers[i]),
  }));
  return {
    master: typeof settings.masterVolume === 'number' ? settings.masterVolume : 0.85,
    alerts: typeof settings.alertsVolume === 'number' ? settings.alertsVolume : 1,
    voice: typeof settings.voiceVolume === 'number' ? settings.voiceVolume : 1,
    tiers,
    win: resolveTargetForClient(settings.sounds.win),
  };
}

/** Transforme une URL MyInstant (page ou mp3) en URL mp3 directe. */
async function resolveSoundUrl(rawInput) {
  let input = String(rawInput || '').trim();
  if (!input) throw new Error('URL vide');
  if (!/^https?:\/\//i.test(input)) {
    if (/^(www\.)?myinstants\.com\//i.test(input)) input = 'https://' + input;
    else throw new Error('URL invalide (commence par https://)');
  }
  const u = await assertPublicUrl(input);
  const host = u.hostname.toLowerCase();
  const isMyInstant = host === 'myinstants.com' || host === 'www.myinstants.com' || host.endsWith('.myinstants.com');

  if (isMyInstant) {
    if (/\.mp3$/i.test(u.pathname)) return u.toString();
    const page = await fetchBuffer(u.toString(), { timeout: 9000, maxBytes: 1024 * 1024 });
    if (!page.ok || !page.buffer) throw new Error('Impossible de charger la page MyInstant');
    const html = page.buffer.toString('utf8');
    let found = null;
    const abs = html.match(/https?:\/\/[^"'\s<>]+?\.mp3(?:\?[^"'\s<>]*)?/i);
    if (abs) found = abs[0];
    if (!found) {
      const rel = html.match(/["'](\/media\/sounds\/[^"']+?\.mp3)["']/i);
      if (rel) found = 'https://www.myinstants.com' + rel[1];
    }
    if (!found) throw new Error("Aucun son trouvé sur cette page MyInstant");
    found = found.replace(/&amp;/g, '&');
    const finalUrl = await assertPublicUrl(found);
    return finalUrl.toString();
  }

  // URL directe (autre site) : on vérifie juste qu'elle est publique
  return u.toString();
}

const proxyCache = new Map(); // url -> {buffer, contentType, ts}
const MAX_PROXY_ENTRIES = 16;

async function proxySound(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) throw new Error('URL manquante');
  const u = await assertPublicUrl(input);
  const key = u.toString();
  const cached = proxyCache.get(key);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) return cached;

  const res = await fetchBuffer(key, {
    timeout: 12000,
    maxBytes: 12 * 1024 * 1024,
    headers: { 'Accept': 'audio/*,*/*;q=0.8' },
  });
  if (!res.ok || !res.buffer || !res.buffer.length) throw new Error('Impossible de télécharger le son (' + (res.status || 'réseau') + ')');
  const ct = (res.contentType || '').split(';')[0].trim().toLowerCase();
  const okType = ct.startsWith('audio/') || ct === 'application/octet-stream' || ct === 'video/mp4' || ct === 'video/ogg' || ct === 'binary/octet-stream';
  if (!okType) throw new Error('Le lien ne pointe pas vers un fichier audio (' + (ct || 'inconnu') + ')');
  const entry = { buffer: res.buffer, contentType: ct, ts: Date.now() };
  proxyCache.set(key, entry);
  if (proxyCache.size > MAX_PROXY_ENTRIES) {
    const oldest = [...proxyCache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) proxyCache.delete(oldest[0]);
  }
  return entry;
}

module.exports = {
  TIER_RANGES, tierForDiamonds, getTargetConfig, resolveTargetForClient,
  buildResolvedSounds, resolveSoundUrl, proxySound,
};
