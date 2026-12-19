'use strict';

const fs = require('fs');
const path = require('path');
const simpleIcons = require('simple-icons');
const BRANDS = require('./brands');
const { store, DIRS } = require('./store');
const blobstore = require('./blobstore');
const { normalize, slugify, fetchBuffer, imageDimensions, escapeHtml, assertPublicUrl } = require('./util');

// ── Index Simple Icons ───────────────────────────────────────────────────────
const iconBySlug = new Map();
const iconByNorm = new Map();
for (const icon of Object.values(simpleIcons)) {
  if (!icon || !icon.slug || !icon.path) continue;
  iconBySlug.set(icon.slug, icon);
  const n = normalize(icon.title);
  if (n && !iconByNorm.has(n)) iconByNorm.set(n, icon);
  const compact = n.replace(/ /g, '');
  if (compact && !iconByNorm.has(compact)) iconByNorm.set(compact, icon);
}

function findIcon(brand) {
  if (brand.si) {
    const found = iconBySlug.get(brand.si);
    if (found) return found;
  }
  const candidates = [brand.name, ...(brand.aliases || [])];
  for (const c of candidates) {
    const n = normalize(c);
    if (!n) continue;
    const found = iconByNorm.get(n) || iconByNorm.get(n.replace(/ /g, ''));
    if (found) return found;
  }
  return null;
}

// ── Registre des logos ──────────────────────────────────────────────────────
const builtin = [];
const seenIds = new Set();
for (const b of BRANDS) {
  let id = 'b-' + slugify(b.name);
  let n = 2;
  while (seenIds.has(id)) id = 'b-' + slugify(b.name) + '-' + n++;
  seenIds.add(id);
  const icon = findIcon(b);
  const aliases = [];
  const seenAlias = new Set();
  for (const a of [b.name, ...(b.aliases || [])]) {
    const na = normalize(a);
    if (!na || seenAlias.has(na)) continue;
    seenAlias.add(na);
    aliases.push(na);
  }
  builtin.push({
    id,
    name: b.name,
    domain: b.domain || '',
    cat: b.cat || 'Divers',
    aliases,
    custom: false,
    icon: icon ? { slug: icon.slug, hex: icon.hex, path: icon.path } : null,
  });
}

const customMap = new Map();
for (const c of store.customLogos) {
  customMap.set(c.id, {
    id: c.id,
    name: c.name,
    domain: '',
    cat: 'Personnalisé',
    aliases: uniqueAliases([c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]),
    custom: true,
    file: c.file || '',
    imageUrl: c.imageUrl || '',
    icon: null,
  });
}

function uniqueAliases(list) {
  const out = [];
  const seen = new Set();
  for (const a of list) {
    const n = normalize(a);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

const builtinMap = new Map(builtin.map(l => [l.id, l]));

function allLogos() {
  return [...builtin, ...customMap.values()];
}

function getLogo(id) {
  return builtinMap.get(id) || customMap.get(id) || null;
}

function publicLogo(logo) {
  if (!logo) return null;
  return {
    id: logo.id,
    name: logo.name,
    domain: logo.domain,
    cat: logo.cat,
    custom: !!logo.custom,
    aliases: logo.aliases,
    imageUrl: `/api/logo-image/${encodeURIComponent(logo.id)}`,
  };
}

// ── Sac mélangé (tirage sans répétition) ────────────────────────────────────
let bag = [];
let lastDrawnId = null;

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function refillBag() {
  bag = allLogos().map(l => l.id);
  shuffle(bag);
  if (bag.length > 1 && bag[bag.length - 1] === lastDrawnId) {
    [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
  }
}

function drawNext() {
  if (!allLogos().length) return null;
  if (!bag.length) refillBag();
  let id = bag.pop();
  let guard = 0;
  while (allLogos().length > 1 && (id === lastDrawnId || !getLogo(id)) && guard++ < 50) {
    if (!getLogo(id)) {
      if (!bag.length) refillBag();
      id = bag.pop();
    } else {
      // remettre le dernier logo tiré dans le sac et en prendre un autre
      bag.unshift(id);
      id = bag.pop();
    }
  }
  lastDrawnId = id;
  return getLogo(id);
}

// ── Tirage déterministe par manche ──────────────────────────────────────────
// Plusieurs instances Vercel peuvent calculer la même transition de manche en
// parallèle : le logo choisi dépend uniquement de la graine de session et du
// numéro de manche, ce qui garantit le même logo partout.
const orderCache = new Map();

function hashString(str) {
  let h = 2166136261;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededOrder(seed) {
  const ids = allLogos().map(l => l.id).sort();
  let state = hashString(seed) || 1;
  const rnd = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  if (ids.length > 1 && ids[ids.length - 1] === ids[0]) {
    [ids[0], ids[ids.length - 1]] = [ids[ids.length - 1], ids[0]];
  }
  return ids;
}

function forRound(seed, index) {
  const list = allLogos();
  if (!list.length) return null;
  const idsKey = list.map(l => l.id).sort().join(',');
  const cacheKey = String(seed) + '|' + idsKey;
  let order = orderCache.get(cacheKey);
  if (!order) {
    order = seededOrder(seed);
    if (orderCache.size > 8) orderCache.clear();
    orderCache.set(cacheKey, order);
  }
  const n = Math.max(0, Math.round(Number(index) || 0));
  const id = order[n % order.length];
  return getLogo(id) || null;
}

function customEntryFromRecord(c) {
  return {
    id: c.id,
    name: c.name,
    domain: '',
    cat: 'Personnalisé',
    aliases: uniqueAliases([c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]),
    custom: true,
    file: c.file || '',
    imageUrl: c.imageUrl || '',
    icon: null,
  };
}

/**
 * Ajoute un logo personnalisé. `id` et `file` peuvent être pré-générés (flux
 * Vercel : le fichier est d'abord stocké dans Redis, puis le daemon enregistre
 * le logo). En local, `fileBuffer` + `fileExt` sont écrits dans data/uploads.
 */
function addCustom({ id: presetId, name, aliases, file, imageUrl, fileBuffer, fileExt }) {
  const id = presetId || ('c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
  let savedFile = file || '';
  if (fileBuffer && fileExt) {
    savedFile = savedFile || (id + fileExt);
    try {
      fs.mkdirSync(DIRS.uploads, { recursive: true });
      fs.writeFileSync(path.join(DIRS.uploads, path.basename(savedFile)), fileBuffer);
    } catch (err) {
      console.warn('[logos] écriture upload impossible :', err.message);
    }
  }
  const entry = customEntryFromRecord({
    id, name, aliases, file: savedFile, imageUrl,
  });
  entry.name = String(name).trim().slice(0, 60);
  entry.aliases = uniqueAliases([entry.name, ...(aliases || [])]);
  customMap.set(id, entry);
  store.customLogos = store.customLogos.filter(c => c.id !== id);
  store.customLogos.push({
    id, name: entry.name, aliases: entry.aliases, file: entry.file, imageUrl: entry.imageUrl,
  });
  store.saveCustomLogos();
  if (!bag.includes(id)) {
    const pos = Math.floor(Math.random() * (bag.length + 1));
    bag.splice(pos, 0, id);
  }
  return entry;
}

function removeCustom(id) {
  const entry = customMap.get(id);
  if (!entry) return false;
  customMap.delete(id);
  bag = bag.filter(x => x !== id);
  if (entry.file) {
    // blobstore gère le fichier local (data/uploads) comme le blob Redis
    blobstore.removeBlob(entry.file).catch(() => {});
  }
  store.customLogos = store.customLogos.filter(c => c.id !== id);
  store.saveCustomLogos();
  clearCache(id);
  return true;
}

/** Supprime tous les logos personnalisés (liste, fichiers et cache). */
function resetCustom() {
  const ids = new Set(customMap.keys());
  if (Array.isArray(store.customLogos)) {
    for (const c of store.customLogos) { if (c && c.id) ids.add(c.id); }
  }
  for (const id of [...customMap.keys()]) removeCustom(id);
  // Nettoie d'éventuelles entrées orphelines restées dans le store.
  if (Array.isArray(store.customLogos) && store.customLogos.length) {
    for (const c of store.customLogos) {
      if (c && c.file) blobstore.removeBlob(c.file).catch(() => {});
      if (c && c.id) clearCache(c.id);
    }
    store.customLogos = [];
    store.saveCustomLogos();
  }
  return ids.size;
}

/** Remplace la liste des logos personnalisés (côté fonction Vercel, sans daemon). */
function setCustomLogos(list) {
  customMap.clear();
  const arr = Array.isArray(list) ? list : [];
  for (const c of arr) {
    if (!c || !c.id || !c.name) continue;
    customMap.set(c.id, customEntryFromRecord(c));
  }
  // retirer d'éventuels ids personnalisés supprimés, ajouter les nouveaux
  const validIds = new Set([...builtinMap.keys(), ...customMap.keys()]);
  const bagSet = new Set(bag);
  bag = bag.filter(id => validIds.has(id));
  for (const id of customMap.keys()) {
    if (!bagSet.has(id) && id !== lastDrawnId) bag.push(id);
  }
}

// ── Cache disque des images ─────────────────────────────────────────────────
function cachePaths(id) {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    bin: path.join(DIRS.logosCache, safe + '.img'),
    meta: path.join(DIRS.logosCache, safe + '.json'),
  };
}

const CACHE_VERSION = 3; // v3 : icônes vectorielles / manifeste web haute résolution privilégiées

function readCache(id, maxAgeMs = 14 * 24 * 3600 * 1000) {
  const { bin, meta } = cachePaths(id);
  try {
    const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
    if (!info || info.version !== CACHE_VERSION || Date.now() - info.fetchedAt > maxAgeMs) return null;
    const buffer = fs.readFileSync(bin);
    if (!buffer.length) return null;
    return { buffer, contentType: info.contentType || 'image/png' };
  } catch {
    return null;
  }
}

function writeCache(id, buffer, contentType, source) {
  try {
    const { bin, meta } = cachePaths(id);
    fs.writeFileSync(bin, buffer);
    fs.writeFileSync(meta, JSON.stringify({ version: CACHE_VERSION, contentType, source, fetchedAt: Date.now() }));
  } catch { /* ignore */ }
}

function clearCache(id) {
  const { bin, meta } = cachePaths(id);
  try { fs.unlinkSync(bin); } catch { /* ignore */ }
  try { fs.unlinkSync(meta); } catch { /* ignore */ }
}

// ── Génération des images ───────────────────────────────────────────────────
const svgCache = new Map();

function iconSvg(icon) {
  if (svgCache.has(icon.slug)) return svgCache.get(icon.slug);
  let hex = (icon.hex || '111111').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 6) hex = '111111';
  // éviter un logo blanc invisible sur la carte blanche
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.88) hex = '1f2937';
  // Grand format intrinsèque pour rester très net sur l'overlay haute résolution.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 24 24"><path fill="#${hex}" d="${icon.path}"/></svg>`;
  svgCache.set(icon.slug, svg);
  return svg;
}

function placeholderSvg(logo) {
  const letter = escapeHtml((logo.name || '?').trim().charAt(0).toUpperCase() || '?');
  const palettes = [
    ['#ff4d9d', '#7c3aed', '#22d3ee'],
    ['#f59e0b', '#ef4444', '#a855f7'],
    ['#22d3ee', '#3b82f6', '#8b5cf6'],
    ['#34d399', '#0ea5e9', '#6366f1'],
  ];
  const p = palettes[Math.abs(hashCode(logo.id)) % palettes.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p[0]}"/><stop offset="0.5" stop-color="${p[1]}"/><stop offset="1" stop-color="${p[2]}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="110" fill="url(#g)"/>
  <circle cx="256" cy="256" r="190" fill="rgba(255,255,255,0.12)"/>
  <text x="256" y="345" font-family="Arial Black, Arial, sans-serif" font-size="250" font-weight="900" text-anchor="middle" fill="#ffffff">${letter}</text>
</svg>`;
}

function hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return h;
}

function placeholder(logo) {
  return { buffer: Buffer.from(placeholderSvg(logo), 'utf8'), contentType: 'image/svg+xml' };
}

async function fetchGoogleFavicon(domain) {
  const r = await fetchBuffer(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=256`, { timeout: 6000, maxBytes: 1024 * 1024 });
  if (!r.ok || !r.buffer || !r.buffer.length) return null;
  const ct = (r.contentType || 'image/png').split(';')[0].trim().toLowerCase();
  if (!ct.startsWith('image/')) return null;
  const dim = imageDimensions(r.buffer, ct);
  const size = Math.max(dim.width, dim.height);
  return { buffer: r.buffer, contentType: ct, size, source: 'google-favicon' };
}

function parseIconSizes(sizes) {
  let best = 0;
  const re = /(\d+)\s*x\s*(\d+)/gi;
  let m;
  while ((m = re.exec(String(sizes || '')))) {
    best = Math.max(best, Number(m[1]) || 0, Number(m[2]) || 0);
  }
  return best;
}

async function scrapeWebsiteIcon(domain) {
  const clean = domain.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const urls = [`https://${clean}/`];
  if (!clean.startsWith('www.')) urls.push(`https://www.${clean}/`);
  // Budget total borné pour rester sous le timeout des fonctions Vercel même
  // si le site répond lentement (le favicon Google est récupéré en parallèle).
  const deadline = Date.now() + 5500;
  const budget = (max) => Math.max(0, Math.min(max, deadline - Date.now()));
  for (const base of urls) {
    const pageBudget = budget(4000);
    if (pageBudget < 400) break;
    const page = await fetchBuffer(base, { timeout: pageBudget, maxBytes: 512 * 1024 });
    if (!page.ok || !page.buffer) continue;
    const pageUrl = page.finalUrl || base;
    const html = page.buffer.toString('utf8').slice(0, 400000);
    const links = html.match(/<link\b[^>]*>/gi) || [];
    const cands = [];
    let manifestHref = '';
    for (const tag of links) {
      const rel = (tag.match(/rel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
      const href = (tag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
      if (!href) continue;
      if (/\bmanifest\b/i.test(rel) && !manifestHref) { manifestHref = href; continue; }
      if (!/icon/i.test(rel) || /mask-icon/i.test(rel)) continue;
      let score = 0;
      if (/apple-touch-icon/i.test(rel)) score += 100;
      else if (/\bicon\b/i.test(rel)) score += 20;
      else continue;
      if (/\.svg(\?|$)/i.test(href)) score += 60;
      const declared = parseIconSizes((tag.match(/sizes\s*=\s*["']([^"']+)["']/i) || [])[1] || '');
      score += Math.min(1024, declared) / 8;
      cands.push({ href, score, base: pageUrl });
    }
    // Icônes du manifeste web (souvent 192–512 px : bien plus nettes que les favicons 32–64 px).
    if (manifestHref) {
      try {
        const manifestBudget = budget(3500);
        if (manifestBudget >= 300) {
        const manifestUrl = new URL(manifestHref, pageUrl).toString();
        const mf = await fetchBuffer(manifestUrl, { timeout: manifestBudget, maxBytes: 512 * 1024 });
        if (mf.ok && mf.buffer) {
          const manifest = JSON.parse(mf.buffer.toString('utf8'));
          const icons = Array.isArray(manifest && manifest.icons) ? manifest.icons : [];
          for (const ic of icons) {
            if (!ic || typeof ic.src !== 'string' || !ic.src) continue;
            const declared = parseIconSizes(ic.sizes);
            const isSvg = /\.svg(\?|$)/i.test(ic.src) || /svg/i.test(String(ic.type || ''));
            cands.push({
              href: ic.src,
              base: mf.finalUrl || manifestUrl,
              score: 50 + Math.min(1024, declared || (isSvg ? 512 : 0)) / 4 + (isSvg ? 60 : 0),
            });
          }
        }
        }
      } catch { /* manifeste invalide ou indisponible */ }
    }
    cands.sort((a, b) => b.score - a.score);
    const seen = new Set();
    let best = null;
    for (const c of cands) {
      let abs;
      try { abs = new URL(c.href, c.base || pageUrl).toString(); } catch { continue; }
      if (!/^https?:\/\//i.test(abs) || seen.has(abs)) continue;
      seen.add(abs);
      if (seen.size > 3) break;
      const iconBudget = budget(3000);
      if (iconBudget < 300) break;
      const res = await fetchBuffer(abs, { timeout: iconBudget, maxBytes: 3 * 1024 * 1024 });
      if (!res.ok || !res.buffer) continue;
      const ct = (res.contentType || '').split(';')[0].trim().toLowerCase();
      if (!ct.startsWith('image/')) continue;
      const dim = imageDimensions(res.buffer, ct);
      const size = Math.max(dim.width, dim.height);
      if (dim.kind !== 'svg' && size < 64) continue;
      const candidate = {
        buffer: res.buffer,
        contentType: ct,
        size: dim.kind === 'svg' ? 1024 : size,
        source: 'website-icon',
      };
      if (!best || candidate.size > best.size) best = candidate;
      if (dim.kind === 'svg' || size >= 512) break;
    }
    if (best) return best;
  }
  return null;
}

const inflight = new Map();

async function resolveBuiltinImage(logo) {
  const cached = readCache(logo.id);
  if (cached) return cached;
  if (!logo.domain) return placeholder(logo);

  // Le favicon Google est souvent limité à 64–128 px : on récupère en parallèle
  // l'icône officielle du site (SVG / apple-touch-icon / manifeste web 192–512 px)
  // pour un rendu bien plus net sur l'overlay.
  const [google, scraped] = await Promise.all([
    fetchGoogleFavicon(logo.domain).catch(() => null),
    scrapeWebsiteIcon(logo.domain).catch(() => null),
  ]);
  let chosen = null;
  if (scraped && (!google || scraped.size >= google.size)) chosen = scraped;
  else if (google) chosen = google;
  else if (scraped) chosen = scraped;

  if (!chosen) return placeholder(logo);
  writeCache(logo.id, chosen.buffer, chosen.contentType, chosen.source);
  return { buffer: chosen.buffer, contentType: chosen.contentType };
}

async function resolveCustomImage(logo) {
  if (logo.file) {
    try {
      const buf = await blobstore.getBlob(logo.file);
      if (buf && buf.length) {
        return { buffer: buf, contentType: extToImageType(logo.file) };
      }
    } catch { /* ignore */ }
    return placeholder(logo);
  }
  if (logo.imageUrl) {
    const cached = readCache(logo.id, 7 * 24 * 3600 * 1000);
    if (cached) return cached;
    try {
      const u = await assertPublicUrl(logo.imageUrl);
      const res = await fetchBuffer(u.toString(), { timeout: 8000, maxBytes: 5 * 1024 * 1024 });
      const ct = (res.contentType || '').split(';')[0].trim().toLowerCase();
      if (res.ok && res.buffer && res.buffer.length && ct.startsWith('image/')) {
        writeCache(logo.id, res.buffer, ct, 'custom-url');
        return { buffer: res.buffer, contentType: ct };
      }
    } catch { /* ignore */ }
    return placeholder(logo);
  }
  return placeholder(logo);
}

function extToImageType(file) {
  const ext = path.extname(file || '').toLowerCase();
  return { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
}

async function getImage(id) {
  const logo = getLogo(id);
  if (!logo) return null;
  if (logo.icon) {
    return { buffer: Buffer.from(iconSvg(logo.icon), 'utf8'), contentType: 'image/svg+xml' };
  }
  if (logo.custom) return resolveCustomImage(logo);
  if (inflight.has(id)) return inflight.get(id);
  const job = (async () => {
    try { return await resolveBuiltinImage(logo); }
    catch { return placeholder(logo); }
    finally { inflight.delete(id); }
  })();
  inflight.set(id, job);
  return job;
}

// ── Pré-chargement en arrière-plan ──────────────────────────────────────────
let prewarmStarted = false;
function startPrewarm() {
  if (prewarmStarted || process.env.NO_PREWARM === '1') return;
  prewarmStarted = true;
  const pending = builtin.filter(l => !l.icon && l.domain && !readCache(l.id));
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const logo = pending[cursor++];
      if (readCache(logo.id)) continue;
      try { await getImage(logo.id); } catch { /* ignore */ }
      await new Promise(r => setTimeout(r, 150));
    }
  };
  setTimeout(() => { worker(); worker(); }, 1500);
}

function stats() {
  return {
    builtinCount: builtin.length,
    customCount: customMap.size,
    simpleIconCount: builtin.filter(l => l.icon).length,
  };
}

module.exports = {
  builtin, allLogos, getLogo, publicLogo, drawNext, forRound, addCustom, removeCustom, resetCustom,
  setCustomLogos, getImage, startPrewarm, stats, placeholderSvg,
};
