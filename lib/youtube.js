'use strict';

// Recherche YouTube côté serveur (sans clé API) pour :
// - jouer les titres des playlists Deezer en entier (audio/vidéo YouTube) ;
// - résoudre le choix de musique d'un viewer (nom de titre, lien YouTube ou Deezer).
// Les résultats sont mis en cache et vérifiés via oEmbed pour éviter les vidéos
// dont la lecture intégrée est désactivée.

const deezer = require('./deezer');

const SEARCH_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 150;
const FETCH_TIMEOUT_MS = 9000;
const MAX_QUERY_CHARS = 200;

const searchCache = new Map();

function cacheGet(key) {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttl) {
    searchCache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const first = searchCache.keys().next().value;
    if (first !== undefined) searchCache.delete(first);
  }
  searchCache.set(key, { value, at: Date.now(), ttl: SEARCH_TTL_MS });
}

function normalizeText(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function fetchWithTimeout(url, options) {
  const opts = Object.assign({}, options || {});
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  }
  return fetch(url, opts);
}

const BROWSER_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8',
  'cookie': 'CONSENT=YES+cb.20220419-08-p0.fr+FX+111; SOCS=CAI',
};

/** Extrait un identifiant de vidéo YouTube depuis un lien. */
function parseYouTubeVideoId(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  let id = '';
  if (host === 'youtu.be') {
    id = u.pathname.split('/').filter(Boolean)[0] || '';
  } else if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') || '';
    if (!id) {
      const m = /^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/.exec(u.pathname);
      if (m) id = m[1];
    }
  } else {
    return '';
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
}

function parseDurationSeconds(text) {
  const s = String(text || '').trim();
  if (!s || !/^\d+(?::\d{1,2}){1,2}$/.test(s)) return 0;
  const parts = s.split(':').map(Number);
  let total = 0;
  for (const p of parts) total = total * 60 + p;
  return total;
}

function extractInitialData(html) {
  const patterns = [
    /var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
    /window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
    /ytInitialData"?\]\s*=\s*(\{[\s\S]*?\});/,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (!m) continue;
    try { return JSON.parse(m[1]); } catch { /* essaie le motif suivant */ }
  }
  return null;
}

function textOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map(r => (r && r.text) || '').join('');
  if (Array.isArray(node)) return node.map(r => (r && r.text) || '').join('');
  return '';
}

function parseVideoRenderer(v) {
  if (!v || typeof v !== 'object') return null;
  const id = String(v.videoId || '');
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const title = textOf(v.title);
  const author = textOf(v.ownerText) || textOf(v.longBylineText) || textOf(v.shortBylineText);
  let lengthText = textOf(v.lengthText);
  let live = false;
  if (Array.isArray(v.thumbnailOverlays)) {
    for (const o of v.thumbnailOverlays) {
      const t = o && o.thumbnailOverlayTimeStatusRenderer;
      if (!t) continue;
      if (!lengthText) lengthText = textOf(t.text);
      if (String(t.style || '').toUpperCase() === 'LIVE') live = true;
    }
  }
  if (Array.isArray(v.badges)) {
    for (const b of v.badges) {
      const style = String((b && b.metadataBadgeRenderer && b.metadataBadgeRenderer.style) || '');
      if (/LIVE/i.test(style)) live = true;
    }
  }
  if (/^(en direct|live|premiere|première)$/i.test(lengthText.trim())) live = true;
  const seconds = parseDurationSeconds(lengthText);
  return {
    videoId: id,
    title: String(title || ''),
    author: String(author || ''),
    durationText: String(lengthText || ''),
    seconds,
    live,
    upcoming: !!v.upcomingEventData,
  };
}

function collectResults(data) {
  const out = [];
  const seen = new Set();
  const stack = [data];
  let guard = 0;
  while (stack.length && guard < 20000) {
    guard++;
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
      continue;
    }
    if (node.videoRenderer) {
      const parsed = parseVideoRenderer(node.videoRenderer);
      if (parsed && !seen.has(parsed.videoId)) {
        seen.add(parsed.videoId);
        out.push(parsed);
      }
    }
    const keys = Object.keys(node);
    for (let i = keys.length - 1; i >= 0; i--) {
      const val = node[keys[i]];
      if (val && typeof val === 'object') stack.push(val);
    }
  }
  return out;
}

const BAD_WORDS = [
  'karaoke', 'cover', 'reprise', 'reaction', 'remix', 'slowed', 'nightcore', '8d',
  'sped up', 'speed up', 'parody', 'instrumental', 'tuto', 'tutorial', 'live at',
  'en concert', 'concert', 'acoustic', 'piano', 'paroles', 'lyrics', 'teaser', 'short',
];

function scoreCandidate(v, query) {
  const q = normalizeText(query);
  const qTokens = q.split(' ').filter(t => t.length > 1);
  const titleN = normalizeText(v.title);
  const authorN = normalizeText(v.author);
  const hay = titleN + ' ' + authorN;
  let score = 0;
  if (qTokens.length) {
    let hits = 0;
    for (const tok of qTokens) if (hay.includes(tok)) hits++;
    score += Math.round((hits / qTokens.length) * 30);
  }
  const authorLower = String(v.author || '').toLowerCase();
  const titleLower = String(v.title || '').toLowerCase();
  // Les chaînes « Artiste - Topic » diffusent les pistes officielles complètes
  // et autorisent presque toujours la lecture intégrée.
  if (/\s-\s*topic\s*$/.test(authorLower)) score += 35;
  if (/vevo/i.test(authorLower) || /\bofficial\b/.test(titleLower)) score += 8;
  if (authorN.split(' ').some(t => t.length > 2 && q.includes(t))) score += 10;
  if (/official (music )?video|clip officiel|vidéo officielle|official audio|audio officiel/.test(titleLower)) score += 6;
  if (/(^|\s)(audio|official)(\s|$)/.test(titleLower)) score += 4;
  const qLower = ' ' + String(query || '').toLowerCase() + ' ';
  for (const w of BAD_WORDS) {
    if (titleLower.includes(w) && !qLower.includes(w)) score -= 28;
  }
  if (v.seconds > 0) {
    if (v.seconds < 50) score -= 45;
    else if (v.seconds <= 720) score += 12;
    else if (v.seconds <= 1200) score += 6;
    else if (v.seconds > 1800) score -= 15;
  }
  if (v.live) score -= 40;
  return score;
}

async function checkEmbed(videoId) {
  try {
    const url = 'https://www.youtube.com/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) + '&format=json';
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
    if (res.status === 200) {
      let meta = null;
      try { meta = await res.json(); } catch { /* ignore */ }
      return { ok: true, meta };
    }
    try { if (res.body && res.body.cancel) res.body.cancel().catch(() => {}); } catch { /* ignore */ }
    return { ok: false, status: res.status };
  } catch {
    return { ok: false, network: true };
  }
}

/**
 * Titre et auteur d'une vidéo YouTube via oEmbed (affichage « musique en cours »).
 * Mis en cache 30 min pour éviter de rappeler YouTube à chaque morceau.
 */
async function fetchVideoMeta(videoId) {
  const id = String(videoId || '').trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    throw new Error('Identifiant vidéo YouTube invalide.');
  }
  const cacheKey = 'meta:' + id;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  const emb = await checkEmbed(id);
  if (!emb.ok) {
    if (emb.network) throw new Error('Impossible de joindre YouTube pour récupérer le titre.');
    throw new Error('Vidéo YouTube introuvable.');
  }
  const meta = emb.meta || {};
  const out = {
    videoId: id,
    title: String(meta.title || ''),
    author: String(meta.author_name || ''),
  };
  if (out.title) cacheSet(cacheKey, out);
  return out;
}

/** Recherche le meilleur résultat YouTube lisible en intégré pour une requête texte. */
async function searchYouTube(input) {
  const query = String(input == null ? '' : input).trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_CHARS);
  if (!query) throw new Error('Écris le nom du titre ou de l’artiste (ex. : Daft Punk — Get Lucky).');
  const cacheKey = normalizeText(query);
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '&hl=fr&gl=FR';
  let res;
  try {
    res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS });
  } catch {
    throw new Error('Impossible de joindre YouTube pour rechercher ce titre. Vérifie ta connexion internet puis réessaie.');
  }
  if (!res.ok) {
    throw new Error('YouTube est momentanément indisponible (erreur ' + res.status + ').');
  }
  let html = '';
  try { html = await res.text(); } catch { html = ''; }
  const data = extractInitialData(html);
  if (!data) throw new Error('Réponse YouTube illisible. Réessaie dans quelques instants.');
  // Mots significatifs de la demande : sert à écarter les résultats sans
  // rapport (YouTube renvoie parfois des vidéos hors sujet pour une recherche
  // introuvable). Un titre valide doit reprendre au moins la moitié des mots.
  const queryTokens = normalizeText(query).split(' ').filter(t => t.length >= 2);
  const reqTokens = queryTokens.length ? queryTokens : normalizeText(query).split(' ').filter(Boolean);
  const candidates = collectResults(data)
    // On écarte les lives et les vidéos trop courtes (teasers, shorts) :
    // les chansons doivent être jouées en entier.
    .filter(v => !v.upcoming && !v.live && !(v.seconds > 0 && v.seconds < 45))
    .map(v => {
      const hay = normalizeText((v.title || '') + ' ' + (v.author || ''));
      let hits = 0;
      for (const tok of reqTokens) if (hay.includes(tok)) hits++;
      return { v, score: scoreCandidate(v, query), hits };
    })
    .filter(x => !reqTokens.length || (x.hits >= 1 && x.hits / reqTokens.length >= 0.5))
    .sort((a, b) => b.score - a.score)
    .map(x => x.v);

  if (!candidates.length) {
    throw new Error('Aucun titre trouvé sur YouTube pour « ' + query + ' ». Essaie avec le nom de l’artiste et du titre.');
  }

  let networkFails = 0;
  for (const cand of candidates.slice(0, 6)) {
    const emb = await checkEmbed(cand.videoId);
    if (emb.ok) {
      const meta = emb.meta || {};
      const out = {
        videoId: cand.videoId,
        title: cand.title || meta.title || query,
        author: cand.author || meta.author_name || '',
        duration: cand.seconds || 0,
        durationText: cand.durationText || '',
        url: 'https://www.youtube.com/watch?v=' + cand.videoId,
        query,
      };
      cacheSet(cacheKey, out);
      return out;
    }
    if (emb.network) networkFails++;
  }
  if (networkFails > 0) {
    // Vérification oEmbed injoignable : on laisse le lecteur tenter le meilleur résultat.
    const cand = candidates[0];
    const out = {
      videoId: cand.videoId,
      title: cand.title || query,
      author: cand.author || '',
      duration: cand.seconds || 0,
      durationText: cand.durationText || '',
      url: 'https://www.youtube.com/watch?v=' + cand.videoId,
      query,
    };
    cacheSet(cacheKey, out);
    return out;
  }
  throw new Error('Aucune vidéo lisible trouvée sur YouTube pour « ' + query + ' ». Essaie avec le nom de l’artiste et du titre.');
}

/** Résout un choix de musique : lien YouTube, lien Deezer ou recherche texte. */
async function resolveMusicInput(input) {
  const raw = String(input == null ? '' : input).trim().slice(0, 300);
  if (!raw) throw new Error('Écris le nom du titre ou de l’artiste (ex. : Daft Punk — Get Lucky).');

  const ytId = parseYouTubeVideoId(raw);
  if (ytId) {
    const emb = await checkEmbed(ytId);
    if (!emb.ok) {
      throw new Error('Cette vidéo YouTube ne peut pas être lue en intégré. Essaie un autre titre ou un autre lien.');
    }
    const meta = emb.meta || {};
    return {
      videoId: ytId,
      title: meta.title || 'Vidéo YouTube',
      author: meta.author_name || '',
      duration: 0,
      url: 'https://www.youtube.com/watch?v=' + ytId,
      source: 'youtube',
      query: raw,
    };
  }

  if (/(^|[.\/])(deezer\.com|link\.deezer\.com|deezer\.page\.link)(\/|$)/i.test(raw)) {
    const dz = await deezer.resolveDeezer(raw);
    const first = dz.tracks && dz.tracks[0];
    if (!first) throw new Error('Ce lien Deezer ne contient aucune piste lisible.');
    const q = [first.artist, first.title].filter(Boolean).join(' ');
    const res = await searchYouTube(q);
    return { ...res, source: 'deezer', query: raw };
  }

  const res = await searchYouTube(raw);
  return { ...res, source: 'search' };
}

module.exports = {
  parseYouTubeVideoId,
  searchYouTube,
  fetchVideoMeta,
  resolveMusicInput,
  _parseDurationSeconds: parseDurationSeconds,
  _extractInitialData: extractInitialData,
  _collectResults: collectResults,
  _scoreCandidate: scoreCandidate,
  _clearCache() { searchCache.clear(); },
};
