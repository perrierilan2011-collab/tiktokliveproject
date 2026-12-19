'use strict';

// Playlists / titres / albums Deezer via l'API publique (sans clé) :
// - résolution d'un lien Deezer (y compris liens courts link.deezer.com) ;
// - liste des pistes avec aperçu MP3 de 30 s (URL signée qui expire) ;
// - obtention d'une URL d'aperçu fraîche à la demande (redirection /api/deezer/preview/:id).

const API_BASE = 'https://api.deezer.com';
const FETCH_TIMEOUT_MS = 9000;
const PLAYLIST_TTL_MS = 10 * 60 * 1000;
const PREVIEW_TTL_MS = 4 * 60 * 1000;
const MAX_TRACKS = 100;
const MAX_PAGES = 2;
const MAX_CACHE_ENTRIES = 80;

const playlistCache = new Map();
const previewCache = new Map();

function cacheGet(map, key) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttl) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(map, key, value, ttl) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
  map.set(key, { value, at: Date.now(), ttl });
}

function deezerError(message) {
  const err = new Error(message);
  err.isDeezer = true;
  return err;
}

/** Extrait un identifiant Deezer depuis une URL ou une chaîne. */
function parseDeezerUrl(input) {
  let s = String(input || '').trim();
  if (!s) return null;
  if (/^(www\.|m\.)?(deezer\.com|link\.deezer\.com|deezer\.page\.link)\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
  if (host === 'link.deezer.com' || host === 'deezer.page.link') {
    return { kind: 'short', url: u.href };
  }
  if (host !== 'deezer.com') return null;
  const m = /\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|track|album)\/(\d+)/i.exec(u.pathname);
  if (!m) return { kind: 'unknown', url: u.href };
  return { kind: m[1].toLowerCase(), id: m[2] };
}

async function fetchWithTimeout(url, options) {
  const opts = Object.assign({}, options || {});
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  }
  return fetch(url, opts);
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
  } catch (err) {
    throw deezerError('Impossible de joindre Deezer pour le moment. Vérifie ta connexion internet puis réessaie.');
  }
  if (res.status === 429 || res.status === 403) {
    throw deezerError('Deezer limite temporairement les requêtes. Réessaie dans quelques secondes.');
  }
  if (!res.ok) throw deezerError('Deezer est momentanément indisponible (erreur ' + res.status + ').');
  let data;
  try { data = await res.json(); } catch { throw deezerError('Réponse Deezer illisible.'); }
  if (data && data.error) {
    const type = String((data.error && data.error.type) || '');
    const code = Number(data.error && data.error.code);
    if (type === 'DataException' || code === 800) {
      throw deezerError('Playlist ou titre Deezer introuvable (lien incorrect, supprimé ou privé).');
    }
    if (code === 4 || code === 700) {
      throw deezerError('Deezer limite temporairement les requêtes. Réessaie dans quelques secondes.');
    }
    throw deezerError('Deezer a refusé la demande (' + ((data.error && data.error.message) || 'erreur') + ').');
  }
  return data;
}

/** Suit une redirection éventuelle d'un lien court Deezer et extrait la cible. */
async function resolveShortLink(url) {
  let current = url;
  for (let i = 0; i < 5; i++) {
    let res;
    try {
      res = await fetchWithTimeout(current, { redirect: 'manual', headers: { Accept: 'text/html,application/xhtml+xml' } });
    } catch (err) {
      throw deezerError('Impossible de résoudre ce lien court Deezer. Colle directement le lien de la playlist (https://www.deezer.com/fr/playlist/…).');
    }
    if (res.status >= 300 && res.status < 400) {
      try { if (res.body && res.body.cancel) res.body.cancel().catch(() => {}); } catch { /* ignore */ }
      const loc = res.headers.get('location');
      if (!loc) break;
      let next;
      try { next = new URL(loc, current); } catch { break; }
      if (!/^https?:$/.test(next.protocol)) break;
      // On ne suit que des redirections vers des domaines Deezer (pas de SSRF).
      const host = next.hostname.toLowerCase();
      const deezerHost = host === 'deezer.com' || host.endsWith('.deezer.com') || host === 'deezer.page.link';
      if (!deezerHost) break;
      const parsed = parseDeezerUrl(next.href);
      if (parsed && parsed.kind !== 'short') return parsed;
      if (!parsed || parsed.kind !== 'short') break;
      current = next.href;
      continue;
    }
    // Certains liens courts renvoient une page HTML avec l'URL cible dedans.
    let body = '';
    try { body = await res.text(); } catch { body = ''; }
    const m = /https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|track|album)\/(\d+)/i.exec(body);
    if (m) return { kind: m[1].toLowerCase(), id: m[2] };
    const appM = /deezer:\/\/(playlist|track|album)\/(\d+)/i.exec(body);
    if (appM) return { kind: appM[1].toLowerCase(), id: appM[2] };
    break;
  }
  throw deezerError("Lien court Deezer non reconnu. Ouvre-le dans un navigateur puis colle l'URL complète de la playlist (https://www.deezer.com/fr/playlist/…).");
}

function mapTrack(t) {
  const artist = (t && t.artist && (t.artist.name || t.artist)) || '';
  const album = (t && t.album) || {};
  return {
    id: String(t && t.id != null ? t.id : ''),
    title: String((t && (t.title_short || t.title)) || 'Titre'),
    artist: typeof artist === 'string' ? artist : String(artist.name || ''),
    duration: Number(t && t.duration) || 0,
    hasPreview: !!(t && t.preview),
    cover: String(album.cover_medium || album.cover_big || album.cover_small || ''),
  };
}

function cleanTracks(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const t = mapTrack(raw);
    // On garde toutes les pistes (même sans extrait Deezer) : elles sont lues
    // en entier via YouTube, l'extrait 30 s ne servant que de secours.
    if (!t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
    if (out.length >= MAX_TRACKS) break;
  }
  return out;
}

async function resolvePlaylist(id) {
  const cacheKey = 'playlist:' + id;
  const cached = cacheGet(playlistCache, cacheKey);
  if (cached) return cached;
  const meta = await fetchJson(API_BASE + '/playlist/' + encodeURIComponent(id));
  let url = API_BASE + '/playlist/' + encodeURIComponent(id) + '/tracks?limit=100';
  const raw = [];
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const data = await fetchJson(url);
    const rows = Array.isArray(data && data.data) ? data.data : [];
    raw.push(...rows);
    const collected = cleanTracks(raw);
    if (collected.length >= MAX_TRACKS || collected.length >= (Number(meta.nb_tracks) || MAX_TRACKS)) break;
    const next = data && typeof data.next === 'string' ? data.next : '';
    url = /^https:\/\/api\.deezer\.com\//i.test(next) ? next : '';
  }
  const tracks = cleanTracks(raw);
  if (!tracks.length) throw deezerError("Cette playlist Deezer ne contient aucune piste lisible.");
  const out = {
    kind: 'playlist',
    id: String(meta.id || id),
    title: String(meta.title || 'Playlist Deezer'),
    artist: String((meta.creator && meta.creator.name) || ''),
    cover: String(meta.picture_medium || meta.picture_big || ''),
    nbTracks: Number(meta.nb_tracks) || tracks.length,
    tracks,
  };
  cacheSet(playlistCache, cacheKey, out, PLAYLIST_TTL_MS);
  return out;
}

async function resolveTrack(id) {
  const cacheKey = 'track:' + id;
  const cached = cacheGet(playlistCache, cacheKey);
  if (cached) return cached;
  const data = await fetchJson(API_BASE + '/track/' + encodeURIComponent(id));
  const track = mapTrack(data);
  if (!track.id) throw deezerError('Ce titre Deezer est introuvable.');
  const out = {
    kind: 'track',
    id: track.id,
    title: track.title,
    artist: track.artist,
    cover: String((data.album && data.album.cover_medium) || ''),
    nbTracks: 1,
    tracks: [track],
  };
  cacheSet(playlistCache, cacheKey, out, PLAYLIST_TTL_MS);
  return out;
}

async function resolveAlbum(id) {
  const cacheKey = 'album:' + id;
  const cached = cacheGet(playlistCache, cacheKey);
  if (cached) return cached;
  const data = await fetchJson(API_BASE + '/album/' + encodeURIComponent(id));
  const rows = (data && data.tracks && Array.isArray(data.tracks.data)) ? data.tracks.data : [];
  const tracks = cleanTracks(rows);
  if (!tracks.length) throw deezerError("Cet album Deezer ne contient aucune piste lisible.");
  const out = {
    kind: 'album',
    id: String(data.id || id),
    title: String(data.title || 'Album Deezer'),
    artist: String((data.artist && data.artist.name) || ''),
    cover: String(data.cover_medium || ''),
    nbTracks: Number(data.nb_tracks) || tracks.length,
    tracks,
  };
  cacheSet(playlistCache, cacheKey, out, PLAYLIST_TTL_MS);
  return out;
}

/** Résout une URL Deezer (playlist, titre, album ou lien court). */
async function resolveDeezer(input) {
  let parsed = parseDeezerUrl(input);
  if (!parsed) throw deezerError("Lien Deezer invalide. Colle un lien de playlist Deezer (https://www.deezer.com/fr/playlist/…).");
  if (parsed.kind === 'short') parsed = await resolveShortLink(parsed.url);
  if (!parsed || parsed.kind === 'unknown' || parsed.kind === 'short' || !parsed.id) {
    throw deezerError("Lien Deezer non reconnu. Colle un lien de playlist Deezer (https://www.deezer.com/fr/playlist/…).");
  }
  if (!/^\d+$/.test(String(parsed.id))) throw deezerError('Identifiant Deezer invalide.');
  if (parsed.kind === 'playlist') return resolvePlaylist(parsed.id);
  if (parsed.kind === 'track') return resolveTrack(parsed.id);
  if (parsed.kind === 'album') return resolveAlbum(parsed.id);
  throw deezerError("Lien Deezer non reconnu. Colle un lien de playlist Deezer.");
}

/** Renvoie une URL d'aperçu MP3 fraîche (30 s) pour un titre Deezer. */
async function getPreviewUrl(trackId) {
  const id = String(trackId || '').trim();
  if (!/^\d+$/.test(id)) throw deezerError('Identifiant de titre Deezer invalide.');
  const cached = cacheGet(previewCache, id);
  if (cached) return cached;
  const data = await fetchJson(API_BASE + '/track/' + encodeURIComponent(id));
  const preview = typeof (data && data.preview) === 'string' ? data.preview.trim() : '';
  if (!preview || !/^https?:\/\//i.test(preview)) {
    throw deezerError("Extrait Deezer indisponible pour ce titre.");
  }
  cacheSet(previewCache, id, preview, PREVIEW_TTL_MS);
  return preview;
}

module.exports = {
  parseDeezerUrl, resolveDeezer, resolveShortLink, getPreviewUrl,
  _clearCaches() { playlistCache.clear(); previewCache.clear(); },
};
