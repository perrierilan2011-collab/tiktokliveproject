/* Musique de fond (playlist YouTube / YouTube Music, playlist Deezer ou liens
   audio directs) partagée par l'overlay et l'aperçu du studio.
   - YouTube : API IFrame officielle (playlist ou vidéo en boucle, volume 0–100).
   - Deezer : API publique via le serveur (/api/deezer/resolve) pour la liste
     des titres, puis lecture complète via YouTube (/api/music/search) avec
     repli sur l'extrait MP3 officiel de 30 s (/api/deezer/preview/:id).
   - Audio direct : <audio> séquentiel (plusieurs liens = playlist), boucle auto.
   - Musique suivante : bouton du studio (compteur settings.music.skipSeq).
   - Choix d'un viewer : playRequest() joue le titre choisi puis reprend la playlist.
   Le lecteur est piloté par les réglages serveur : { url, volume (0–1), enabled }. */
(function () {
  'use strict';

  const YT_HOSTS = ['youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com', 'm.youtube.com'];
  const PLAYLIST_ID_RE = /^(PL|UU|LL|OLAK5uy_|RD|FL|UULF|RDMM|RDAMVM)[A-Za-z0-9_-]{8,}$/;
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const UNSUPPORTED_HOSTS = [
    [/(^|\.)spotify\.com$/i, 'Spotify'],
    [/(^|\.)music\.apple\.com$/i, 'Apple Music'],
    [/(^|\.)soundcloud\.com$/i, 'SoundCloud'],
    [/(^|\.)tidal\.com$/i, 'Tidal'],
  ];

  function unsupportedService(token) {
    try {
      const u = new URL(token);
      if (!/^https?:$/.test(u.protocol)) return '';
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      for (const [re, name] of UNSUPPORTED_HOSTS) {
        if (re.test(host)) return name;
      }
    } catch { /* ignore */ }
    return '';
  }

  function clamp01(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
  }

  /** Détecte un lien YouTube / YouTube Music (playlist, vidéo, ou ID brut de playlist). */
  function parseYouTube(token) {
    let s = String(token || '').trim();
    if (!s) return null;
    if (PLAYLIST_ID_RE.test(s)) return { listId: s };
    if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch { return null; }
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (YT_HOSTS.indexOf(host) === -1) return null;
    const list = (u.searchParams.get('list') || '').trim();
    let videoId = (u.searchParams.get('v') || '').trim();
    if (host === 'youtu.be') videoId = u.pathname.split('/').filter(Boolean)[0] || videoId;
    if (u.pathname.startsWith('/embed/') || u.pathname.startsWith('/shorts/') || u.pathname.startsWith('/live/')) {
      videoId = u.pathname.split('/').filter(Boolean)[1] || videoId;
    }
    if (list) return { listId: list, ...(VIDEO_ID_RE.test(videoId) ? { videoId } : {}) };
    if (VIDEO_ID_RE.test(videoId)) return { videoId };
    return null;
  }

  /** Détecte un lien Deezer (playlist, titre, album, ou lien court link.deezer.com). */
  function parseDeezer(token) {
    let s = String(token || '').trim();
    if (!s) return null;
    if (/^(www\.|m\.)?(deezer\.com|link\.deezer\.com|deezer\.page\.link)\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');
    if (host === 'link.deezer.com' || host === 'deezer.page.link') return { shortUrl: u.href };
    if (host !== 'deezer.com') return null;
    const m = /\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(playlist|track|album)\/(\d+)/i.exec(u.pathname);
    if (m) return { kind: m[1].toLowerCase(), id: m[2] };
    return { unknown: true, url: u.href };
  }

  /** Analyse un champ texte : une URL par ligne (ou séparées par des espaces). */
  function parseSources(text) {
    const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
    const youtubes = [];
    const deezers = [];
    const audios = [];
    const builtins = [];
    const invalid = [];
    const unsupported = [];
    for (const tok of tokens) {
      if (/^(builtin(?::[a-z0-9_-]+)?|interne|musique[-_]?integree?)$/i.test(tok)) {
        builtins.push(tok);
        continue;
      }
      const yt = parseYouTube(tok);
      if (yt) { youtubes.push(yt); continue; }
      const dz = parseDeezer(tok);
      if (dz) {
        if (dz.unknown) invalid.push(tok);
        else deezers.push(dz);
        continue;
      }
      if (/^(https?:\/\/|\/)/i.test(tok)) {
        const svc = unsupportedService(tok);
        if (svc) unsupported.push({ token: tok, service: svc });
        else audios.push(tok);
        continue;
      }
      invalid.push(tok);
    }
    let kind = 'none';
    if (builtins.length) kind = 'builtin';
    else if (youtubes.length) kind = 'youtube';
    else if (deezers.length) kind = 'deezer';
    else if (audios.length) kind = 'audio';
    return { kind, youtubes, deezers, audios, builtins, invalid, unsupported };
  }

  function describe(text) {
    const parsed = parseSources(text);
    const hasText = String(text || '').trim().length > 0;
    const kinds = [];
    if (parsed.builtins.length) kinds.push('builtin');
    if (parsed.youtubes.length) kinds.push('youtube');
    if (parsed.deezers.length) kinds.push('deezer');
    if (parsed.audios.length) kinds.push('audio');
    let message;
    if (!kinds.length) {
      if (parsed.unsupported.length) {
        message = parsed.unsupported[0].service + " n'est pas lisible directement : utilise une playlist YouTube / YouTube Music, une playlist Deezer ou un lien audio direct (.mp3).";
      } else {
        message = hasText
          ? 'Lien non reconnu : colle une playlist YouTube / YouTube Music, une playlist Deezer ou un lien audio direct (https://…mp3).'
          : 'Aucune playlist configurée.';
      }
    } else if (kinds.length > 1) {
      const labels = { builtin: 'musique intégrée', youtube: 'YouTube', deezer: 'Deezer', audio: 'audio direct' };
      message = 'Mélange de liens (' + kinds.map(k => labels[k]).join(' + ') + ') : seul le type ' + labels[parsed.kind] + ' est lu (garde un seul type de lien).';
    } else if (parsed.kind === 'builtin') {
      message = 'Musique intégrée détectée ✓ (aucun lien requis, fonctionne hors ligne)';
    } else if (parsed.kind === 'youtube') {
      message = parsed.youtubes[0].listId ? 'Playlist YouTube détectée ✓' : 'Vidéo YouTube détectée ✓';
    } else if (parsed.kind === 'deezer') {
      const dz = parsed.deezers[0];
      if (dz.shortUrl) message = 'Lien Deezer détecté ✓ (titres complets via YouTube)';
      else if (dz.kind === 'playlist') message = 'Playlist Deezer détectée ✓ (titres complets via YouTube)';
      else if (dz.kind === 'track') message = 'Titre Deezer détecté ✓ (lecture complète via YouTube)';
      else message = 'Album Deezer détecté ✓ (titres complets via YouTube)';
    } else {
      message = parsed.audios.length > 1 ? parsed.audios.length + ' pistes audio détectées ✓' : 'Lien audio direct détecté ✓';
    }
    if (parsed.unsupported.length && kinds.length) {
      message += ' (' + parsed.unsupported[0].service + ' ignoré)';
    }
    return { ...parsed, message };
  }

  function youtubeErrorText(code) {
    if (code === 2) return 'Lien YouTube invalide.';
    if (code === 5) return 'Lecteur YouTube indisponible dans ce navigateur.';
    if (code === 100) return 'Playlist ou vidéo YouTube introuvable (lien incorrect, supprimé ou privé).';
    if (code === 101 || code === 150) return 'Lecture intégrée désactivée pour cette vidéo YouTube. Essaie une autre playlist.';
    return 'Lecture YouTube impossible (' + (code == null ? 'erreur' : 'code ' + code) + ').';
  }

  // ── Chargement de l'API IFrame YouTube (une seule fois par page) ─────────
  let ytApiPromise = null;
  function loadYouTubeApi() {
    if (window.YT && typeof window.YT.Player === 'function') return Promise.resolve(window.YT);
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve, reject) => {
      let done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        if (err) { ytApiPromise = null; reject(err); return; }
        resolve(window.YT);
      };
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        if (typeof prev === 'function') { try { prev(); } catch { /* ignore */ } }
        finish();
      };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => finish(new Error('youtube api load error'));
      document.head.appendChild(script);
      setTimeout(() => {
        if (!(window.YT && typeof window.YT.Player === 'function')) finish(new Error('youtube api timeout'));
      }, 15000);
    });
    return ytApiPromise;
  }

  const YT_PLAYER_VARS = {
    autoplay: 1, controls: 0, disablekb: 1, fs: 0, playsinline: 1,
    rel: 0, modestbranding: 1, iv_load_policy: 3,
  };

  // Cache local des titres/auteurs YouTube (repli oEmbed serveur quand
  // l'API IFrame ne fournit pas encore le titre de la vidéo en cours).
  const ytMetaCache = new Map();
  const ytMetaPending = new Map();
  function fetchYouTubeMeta(videoId) {
    const id = String(videoId || '');
    if (!VIDEO_ID_RE.test(id)) return Promise.resolve(null);
    if (ytMetaCache.has(id)) return Promise.resolve(ytMetaCache.get(id));
    if (ytMetaPending.has(id)) return ytMetaPending.get(id);
    const p = fetch('/api/youtube/oembed?v=' + encodeURIComponent(id), { cache: 'no-store' })
      .then(async (res) => {
        let data = {};
        try { data = await res.json(); } catch { /* ignore */ }
        if (!res.ok || !data.ok || !data.title) return null;
        const meta = { title: String(data.title || ''), artist: String(data.author || '') };
        if (ytMetaCache.size > 120) {
          const first = ytMetaCache.keys().next().value;
          if (first !== undefined) ytMetaCache.delete(first);
        }
        ytMetaCache.set(id, meta);
        return meta;
      })
      .catch(() => null)
      .finally(() => { ytMetaPending.delete(id); });
    ytMetaPending.set(id, p);
    return p;
  }

  /** Nom lisible d'une piste audio directe d'après son URL. */
  function audioTitleFromUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return 'Audio direct';
    let name = '';
    try {
      const u = new URL(raw, location.href);
      name = decodeURIComponent((u.pathname.split('/').filter(Boolean).pop() || ''));
    } catch {
      const last = raw.split(/[?#]/)[0].split('/').filter(Boolean).pop() || '';
      try { name = decodeURIComponent(last); } catch { name = last; }
    }
    name = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[+_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return name || 'Audio direct';
  }

  class Player {
    constructor(options) {
      const o = options || {};
      this.container = o.container || null;
      this.onStatus = typeof o.onStatus === 'function' ? o.onStatus : null;
      this.onNowPlaying = typeof o.onNowPlaying === 'function' ? o.onNowPlaying : null;
      this.ytWidth = o.ytWidth || 200;
      this.ytHeight = o.ytHeight || 200;
      this._nowPlayingSig = '';
      this._ytMeta = { videoId: '', title: '', artist: '' };
      this._unlockedAudio = !!(window.LiveAudio && typeof window.LiveAudio.getState === 'function'
        && window.LiveAudio.getState().unlocked);
      this.volume = 0.4;
      this.master = 1;
      this.fallbackBuiltin = true;
      this.enabled = true;
      this.rawUrl = '';
      this.kind = 'none';
      this.wantPlay = false;
      this._builtinActive = false;
      this._parsed = { kind: 'none', youtubes: [], deezers: [], audios: [], builtins: [], invalid: [], unsupported: [] };
      this._skipSeq = null;
      this._playSeq = null;
      // YouTube : playlist / vidéo
      this.yt = null;
      this.ytReady = false;
      this.ytGen = 0;
      this._ytStarted = false;
      this._ytLabel = 'Lecture YouTube';
      // Audio direct (liens .mp3)
      this.audio = null;
      this.audioTracks = [];
      this.trackLabels = [];
      this.audioIndex = 0;
      this._trackSeq = 0;
      this._audioTriedProxy = false;
      this._audioFailCount = 0;
      this._blockedHandler = null;
      // Deezer : liste de pistes + lecteur YouTube dédié + extrait de secours
      this.deezerInfo = null;
      this._deezerGen = 0;
      this.deezerTracks = [];
      this.deezerIndex = 0;
      this._deezerFailCount = 0;
      this.ytDz = null;
      this.ytDzReady = false;
      this._ytDzGen = 0;
      this._ytDzCreating = false;
      this._dzLoadedId = '';
      this._dzLoadedItem = null;
      this._dzLoadedBad = false;
      this.dzAudio = null;
      this._dzAudioSeq = 0;
      // Choix de musique d'un viewer (prioritaire sur la playlist)
      this._request = null;
      this._requestGen = 0;
      this._reqYt = null;
      this._reqReady = false;
      this._resumeAfterRequest = false;
      this.status = { state: 'idle', message: 'Aucune playlist configurée.' };
      // Quand l'audio se déverrouille (autoplay de l'hôte ou clic), on relance
      // automatiquement la lecture si elle attendait une autorisation.
      this._unsubAudio = (window.LiveAudio && typeof window.LiveAudio.onChange === 'function')
        ? window.LiveAudio.onChange((s) => {
            const now = !!(s && s.unlocked);
            const was = this._unlockedAudio;
            this._unlockedAudio = now;
            if (now && !was) this._retryAfterUnlock();
          })
        : null;
      this._updateDataset();
    }

    /** Informations sur la musique en cours (pour l'affichage « Musique en cours »). */
    getNowPlaying() {
      const st = this.status && this.status.state ? this.status.state : 'idle';
      const off = { active: false, title: '', artist: '', kind: '', state: st, requestedBy: '', label: '', source: '', cover: '' };
      if (st !== 'playing' && st !== 'loading' && st !== 'blocked') return off;
      if (this._request) {
        const title = String(this._request.title || 'Titre');
        const artist = String(this._request.author || '');
        const vid = String(this._request.videoId || '');
        return {
          active: true, title, artist, kind: 'request', state: st,
          requestedBy: this._request.requestedBy || '',
          label: this._request.label || [title, artist].filter(Boolean).join(' — '),
          source: "Choix d'un viewer",
          cover: VIDEO_ID_RE.test(vid) ? 'https://i.ytimg.com/vi/' + vid + '/mqdefault.jpg' : '',
        };
      }
      if (!this.wantPlay || !this.enabled) return off;
      if (this.kind === 'builtin') {
        return {
          active: true, title: 'Musique intégrée', artist: '', kind: 'builtin', state: st,
          requestedBy: '', label: 'Musique intégrée', source: 'Musique intégrée', cover: '',
        };
      }
      if (this.kind === 'youtube') {
        let title = '';
        let artist = '';
        let vid = '';
        try {
          const d = this.yt && typeof this.yt.getVideoData === 'function' ? this.yt.getVideoData() : null;
          if (d && d.video_id) vid = String(d.video_id).trim();
          if (d && d.title && !/^Video data request/i.test(String(d.title))) {
            title = String(d.title).trim();
            artist = String(d.author || '').trim();
          }
        } catch { /* ignore */ }
        if (!title && this._ytMeta && this._ytMeta.title) {
          title = this._ytMeta.title;
          artist = this._ytMeta.artist || '';
          if (!vid && this._ytMeta.videoId) vid = String(this._ytMeta.videoId);
        }
        if (!title) {
          const src = this._parsed.youtubes && this._parsed.youtubes[0];
          title = src && src.listId ? 'Playlist YouTube' : 'Vidéo YouTube';
        }
        return {
          active: true, title, artist, kind: 'youtube', state: st, requestedBy: '',
          label: [title, artist].filter(Boolean).join(' — '),
          source: this._ytLabel || 'YouTube',
          cover: VIDEO_ID_RE.test(vid) ? 'https://i.ytimg.com/vi/' + vid + '/mqdefault.jpg' : '',
        };
      }
      if (this.kind === 'deezer') {
        const item = this.deezerTracks[this.deezerIndex];
        if (item && item.title) {
          const title = String(item.title);
          const artist = String(item.artist || '');
          const cover = String(item.cover || (this.deezerInfo && this.deezerInfo.cover) || '');
          return {
            active: true, title, artist, kind: 'deezer', state: st, requestedBy: '',
            label: [title, artist].filter(Boolean).join(' — '),
            source: this._sourceLabel(),
            cover,
          };
        }
        return off;
      }
      if (this.kind === 'audio') {
        const title = audioTitleFromUrl(this.audioTracks[this.audioIndex]);
        return {
          active: true, title, artist: '', kind: 'audio', state: st, requestedBy: '',
          label: title, source: this._sourceLabel(), cover: '',
        };
      }
      return off;
    }

    _updateNowPlaying() {
      const now = this.getNowPlaying();
      const c = this.container;
      if (c && c.dataset) {
        c.dataset.musicNowActive = now.active ? '1' : '0';
        c.dataset.musicNowTitle = now.title || '';
        c.dataset.musicNowArtist = now.artist || '';
        c.dataset.musicNowKind = now.kind || '';
        c.dataset.musicNowBy = now.requestedBy || '';
        c.dataset.musicNowState = now.state || '';
        c.dataset.musicNowCover = now.cover || '';
      }
      const sig = now.active
        ? [now.title, now.artist, now.kind, now.requestedBy, now.state, now.cover || ''].join('|')
        : 'off|' + (now.state || '');
      if (sig === this._nowPlayingSig) return;
      this._nowPlayingSig = sig;
      if (this.onNowPlaying) {
        try { this.onNowPlaying(now, this); } catch { /* ignore */ }
      }
    }

    _retryAfterUnlock() {
      if (!this.wantPlay && !this._request) return;
      if (this._request) {
        if (this._reqYt && this._reqReady) { try { this._reqYt.playVideo(); } catch { /* ignore */ } }
        return;
      }
      if (this.kind === 'builtin') {
        if (!this._builtinActive) {
          this._startBuiltin();
        } else if (this.status.state === 'playing' && /Activer le son/i.test(this.status.message || '')) {
          this._setStatus('playing', '🎵 Musique intégrée (sans lien)');
        }
      } else if (this.kind === 'youtube') {
        if (this.yt && this.ytReady) { try { this.yt.playVideo(); } catch { /* ignore */ } }
      } else if (this.kind === 'audio') {
        if (this.audio && (this.audio.paused || this.status.state === 'blocked')) this._playAudio();
      } else if (this.kind === 'deezer') {
        const item = this.deezerTracks[this.deezerIndex];
        if (item && item.mode === 'preview' && this.dzAudio && (this.dzAudio.paused || this.status.state === 'blocked')) {
          this._playDeezerAudioElement();
        } else if (item && item.mode === 'yt' && this.ytDz && this.ytDzReady) {
          try { this.ytDz.playVideo(); } catch { /* ignore */ }
        } else if (this.status.state === 'blocked') {
          this._playDeezerTrack();
        }
      }
    }

    _sourceLabel() {
      if (this.kind === 'builtin') return 'Musique intégrée';
      if (this.kind === 'youtube') return this._ytLabel;
      if (this.kind === 'deezer') {
        if (!this.deezerTracks.length) return this.deezerInfo && this.deezerInfo.title ? 'Deezer : ' + this.deezerInfo.title : 'Deezer';
        const item = this.deezerTracks[this.deezerIndex] || {};
        const base = this.deezerTracks.length > 1
          ? 'Playlist Deezer ' + (this.deezerIndex + 1) + '/' + this.deezerTracks.length
          : 'Titre Deezer';
        const suffix = item.mode === 'preview' ? ' (extrait 30 s)' : '';
        return item.label ? base + ' — ' + item.label + suffix : base + suffix;
      }
      if (this.kind === 'audio') {
        return this.audioTracks.length > 1
          ? 'Lecture audio ' + (this.audioIndex + 1) + '/' + this.audioTracks.length
          : 'Lecture audio';
      }
      return '';
    }

    _updateDataset() {
      const c = this.container;
      if (c && c.dataset) {
        c.dataset.musicState = this.status.state;
        c.dataset.musicMessage = this.status.message || '';
        c.dataset.musicKind = this.kind;
        c.dataset.musicEnabled = this.enabled ? '1' : '0';
        c.dataset.musicVolume = String(Math.round(this.volume * 100));
        if (this.kind === 'deezer') {
          c.dataset.musicTrack = this.deezerTracks.length
            ? (this.deezerIndex + 1) + '/' + this.deezerTracks.length
            : '';
        } else if (this.kind === 'audio') {
          c.dataset.musicTrack = this.audioTracks.length
            ? (this.audioIndex + 1) + '/' + this.audioTracks.length
            : '';
        } else {
          c.dataset.musicTrack = '';
        }
        c.dataset.musicSource = this._sourceLabel();
        c.dataset.musicRequest = this._request ? this._request.label : '';
        c.dataset.musicRequestedBy = this._request ? this._request.requestedBy : '';
      }
      this._updateNowPlaying();
    }

    _setStatus(state, message) {
      const next = { state, message: message || '' };
      if (this.status.state === next.state && this.status.message === next.message) {
        this._updateDataset();
        return;
      }
      this.status = next;
      this._updateDataset();
      if (this.onStatus) {
        try { this.onStatus(next, this); } catch { /* ignore */ }
      }
    }

    /** Applique les réglages { url, volume (0–1), enabled, skipSeq? } (idempotent). */
    apply(settings) {
      const s = settings && typeof settings === 'object' ? settings : {};
      const raw = typeof s.url === 'string' ? s.url : '';
      const vol = clamp01(s.volume == null ? 0.4 : s.volume);
      const master = clamp01(s.master == null ? 1 : s.master);
      const enabled = s.enabled == null ? true : !!s.enabled;
      this.enabled = enabled;
      if (s.fallbackBuiltin != null) this.fallbackBuiltin = !!s.fallbackBuiltin;

      const masterChanged = Math.abs(master - this.master) > 0.0005;
      if (masterChanged) this.master = master;
      const volChanged = Math.abs(vol - this.volume) > 0.0005;
      if (volChanged) this.volume = vol;
      if (volChanged || masterChanged) this._applyVolume();

      const prevRaw = this.rawUrl;
      const prevWant = this.wantPlay;
      const parsed = parseSources(raw);
      const want = enabled && parsed.kind !== 'none';
      if (raw !== this.rawUrl) {
        this.rawUrl = raw;
        this.wantPlay = want;
        this._rebuild(parsed);
      } else if (want !== this.wantPlay) {
        this.wantPlay = want;
        if (want) this._resume(); else this._pause();
      }

      // Musique suivante demandée depuis le studio (compteur incrémenté côté serveur).
      if (s.skipSeq != null && Number.isFinite(Number(s.skipSeq))) {
        const seq = Math.max(0, Math.round(Number(s.skipSeq)));
        if (this._skipSeq === null) {
          this._skipSeq = seq;
        } else if (seq > this._skipSeq) {
          this._skipSeq = seq;
          if (raw === prevRaw) this.next();
        } else if (seq < this._skipSeq) {
          this._skipSeq = seq;
        }
      }
      // « Lancer la musique » depuis le studio : relance / reprend la lecture
      // (le compteur évite de dépendre d'un simple changement d'activation).
      if (s.playSeq != null && Number.isFinite(Number(s.playSeq))) {
        const pseq = Math.max(0, Math.round(Number(s.playSeq)));
        if (this._playSeq === null) {
          this._playSeq = pseq;
        } else if (pseq > this._playSeq) {
          this._playSeq = pseq;
          // Si la lecture vient déjà d'être (re)lancée par un changement de
          // lien ou de réactivation, inutile de la relancer une seconde fois.
          const resumedByToggle = raw === prevRaw && want && !prevWant;
          if (raw === prevRaw && !resumedByToggle) this._ensurePlaying();
        } else if (pseq < this._playSeq) {
          this._playSeq = pseq;
        }
      }
      this._updateDataset();
    }

    /** Relance la lecture (ou la reprend) si elle est en pause, bloquée ou en erreur. */
    _ensurePlaying() {
      if (!this.enabled) return;
      this.wantPlay = true;
      // Un titre choisi par un viewer est prioritaire : « Lancer la musique »
      // l'interrompt (le serveur a remis activeMusicRequest à zéro) et relance
      // la playlist configurée.
      if (this._request) {
        this._destroyRequest();
        this._resumeUnderlying();
        this._updateDataset();
        return;
      }
      if (this.kind === 'builtin') {
        // Redémarre la boucle intégrée : relance ou donne un retour audible.
        this._startBuiltin();
        this._updateDataset();
        return;
      }
      if (this.kind === 'youtube') {
        const src = this._parsed.youtubes && this._parsed.youtubes[0];
        if (this.yt && this.ytReady) {
          try {
            this.yt.playVideo();
            this._setStatus('loading', 'Démarrage de la lecture YouTube…');
          } catch { /* ignore */ }
        } else if (src) {
          if (this._ytStarted) this._destroyYouTube();
          this._startYouTube(src);
        }
        this._updateDataset();
        return;
      }
      if (this.kind === 'audio') {
        const a = this.audio;
        if (!a) return;
        if (!a.getAttribute('src') || a._dtlFailed || this._audioFailCount > 0) {
          this._audioFailCount = 0;
          this._audioTriedProxy = false;
          this._loadAudioTrack(false);
        } else {
          this._playAudio();
        }
        this._updateDataset();
        return;
      }
      if (this.kind === 'deezer') {
        if (this.status.state === 'error' || this._deezerFailCount > 0) {
          this._deezerFailCount = 0;
          this._destroyDeezerAudio();
          if (!this.deezerTracks.length) {
            const src = this._parsed.deezers && this._parsed.deezers[0];
            if (src) this._startDeezer(src);
          } else {
            this._playDeezerTrack();
          }
        } else {
          this._resumeUnderlying();
        }
        this._updateDataset();
      }
    }

    _applyVolume() {
      const eff = clamp01(this.volume * this.master);
      if (this.kind === 'builtin') {
        if (window.LiveAudio && typeof window.LiveAudio.setBuiltinMusicVolume === 'function') {
          try { window.LiveAudio.setBuiltinMusicVolume(eff); } catch { /* ignore */ }
        }
      } else if (this.kind === 'youtube') {
        if (this.yt && this.ytReady) {
          try { this.yt.setVolume(Math.round(eff * 100)); } catch { /* ignore */ }
        }
      } else if (this.kind === 'audio' && this.audio) {
        try { this.audio.volume = eff; } catch { /* ignore */ }
      } else if (this.kind === 'deezer') {
        if (this.ytDz && this.ytDzReady) {
          try { this.ytDz.setVolume(Math.round(eff * 100)); } catch { /* ignore */ }
        }
        if (this.dzAudio) {
          try { this.dzAudio.volume = eff; } catch { /* ignore */ }
        }
      }
      if (this._reqYt && this._reqReady) {
        try { this._reqYt.setVolume(Math.round(eff * 100)); } catch { /* ignore */ }
      }
      this._updateDataset();
    }

    _rebuild(parsed) {
      this._deezerGen++;
      this.deezerInfo = null;
      this.deezerTracks = [];
      this.deezerIndex = 0;
      this._deezerFailCount = 0;
      this._destroyRequest();
      this._destroyBuiltin();
      this._destroyYouTube();
      this._destroyDeezerYt();
      this._destroyDeezerAudio();
      this._destroyAudio();
      this._parsed = parsed;

      if (parsed.kind === 'builtin' && parsed.builtins && parsed.builtins.length) {
        this.kind = 'builtin';
        if (this.wantPlay) this._startBuiltin();
        else this._setStatus('paused', 'Musique en pause');
      } else if (parsed.kind === 'youtube' && parsed.youtubes.length) {
        const src = parsed.youtubes[0];
        this.kind = 'youtube';
        this._ytLabel = src.listId ? 'Lecture de la playlist YouTube' : 'Lecture YouTube';
        if (this.wantPlay) this._startYouTube(src);
        else this._setStatus('paused', 'Musique en pause');
      } else if (parsed.kind === 'deezer' && parsed.deezers && parsed.deezers.length) {
        this.kind = 'deezer';
        if (this.wantPlay) this._startDeezer(parsed.deezers[0]);
        else this._setStatus('paused', 'Musique en pause');
      } else if (parsed.kind === 'audio' && parsed.audios.length) {
        this._startAudio(parsed.audios);
      } else {
        this.kind = 'none';
        this._setStatus('idle', this.rawUrl ? 'Lien de playlist non reconnu.' : 'Aucune playlist configurée.');
      }
      this._updateDataset();
    }

    _startBuiltin() {
      if (!this.wantPlay || this._request) return;
      if (!window.LiveAudio || typeof window.LiveAudio.startBuiltinMusic !== 'function') {
        this._setStatus('error', 'Musique intégrée indisponible dans ce navigateur.');
        return;
      }
      const ok = window.LiveAudio.startBuiltinMusic(clamp01(this.volume * this.master));
      this._builtinActive = !!ok;
      if (!ok) {
        this._setStatus('error', 'Audio bloqué par le navigateur : clique sur « Activer le son ».');
        return;
      }
      const unlockedNow = !window.LiveAudio.getState || !window.LiveAudio.getState().unlocked;
      if (unlockedNow) {
        this._setStatus('playing', '🎵 Musique intégrée — clique sur « Activer le son »');
        this._armUnlock();
      } else {
        this._setStatus('playing', '🎵 Musique intégrée (sans lien)');
      }
    }

    _destroyBuiltin() {
      this._builtinActive = false;
      if (window.LiveAudio && typeof window.LiveAudio.stopBuiltinMusic === 'function') {
        try { window.LiveAudio.stopBuiltinMusic(); } catch { /* ignore */ }
      }
    }

    /** Si le lien échoue, lance la musique intégrée (si activée) au lieu de rester muet. */
    _fallbackBuiltin(reason) {
      if (!this.fallbackBuiltin || !this.wantPlay || this._request || !this.enabled) {
        this._setStatus('error', reason || 'Lecture impossible.');
        return;
      }
      this._destroyRequest();
      this._destroyYouTube();
      this._destroyDeezerYt();
      this._destroyDeezerAudio();
      this._destroyAudio();
      this._destroyBuiltin();
      this._deezerGen++;
      this._parsed = { ...this._parsed, kind: 'builtin', builtins: ['lofi'] };
      this.kind = 'builtin';
      const ok = window.LiveAudio && typeof window.LiveAudio.startBuiltinMusic === 'function'
        && window.LiveAudio.startBuiltinMusic(clamp01(this.volume * this.master));
      this._builtinActive = !!ok;
      if (!ok) {
        this._setStatus('error', reason || 'Lecture impossible.');
        return;
      }
      this._setStatus('playing', '🎵 Musique intégrée (secours) — ' + (reason || 'lien indisponible'));
      if (!window.LiveAudio.getState || !window.LiveAudio.getState().unlocked) this._armUnlock();
    }

    /** Met à jour le titre/auteur de la vidéo YouTube en cours (API IFrame + oEmbed). */
    _syncYtNowPlaying() {
      const p = this.yt;
      if (!p || this.kind !== 'youtube' || !this.wantPlay) return;
      let data = null;
      try { data = typeof p.getVideoData === 'function' ? p.getVideoData() : null; } catch { /* ignore */ }
      const src = this._parsed.youtubes && this._parsed.youtubes[0];
      const fallbackTitle = src && src.listId ? 'Playlist YouTube' : 'Vidéo YouTube';
      const vid = String((data && data.video_id) || (src && src.videoId) || '');
      const rawTitle = data && data.title ? String(data.title).trim() : '';
      const title = /^Video data request/i.test(rawTitle) ? '' : rawTitle;
      const author = data && data.author ? String(data.author).trim() : '';
      if (title) {
        const changed = !this._ytMeta || this._ytMeta.title !== title || this._ytMeta.artist !== author || this._ytMeta.videoId !== vid;
        this._ytMeta = { videoId: vid, title, artist: author };
        if (changed) this._updateDataset();
        return;
      }
      if (!VIDEO_ID_RE.test(vid)) {
        if (!this._ytMeta || !this._ytMeta.title) {
          this._ytMeta = { videoId: '', title: fallbackTitle, artist: '' };
          this._updateDataset();
        }
        return;
      }
      const cached = ytMetaCache.get(vid);
      if (cached) {
        if (!this._ytMeta || this._ytMeta.videoId !== vid || this._ytMeta.title !== cached.title || this._ytMeta.artist !== cached.artist) {
          this._ytMeta = { videoId: vid, title: cached.title, artist: cached.artist };
          this._updateDataset();
        }
        return;
      }
      if (!this._ytMeta || this._ytMeta.videoId !== vid) {
        this._ytMeta = { videoId: vid, title: fallbackTitle, artist: '' };
        this._updateDataset();
      }
      fetchYouTubeMeta(vid).then((meta) => {
        if (!meta || this.yt !== p || this.kind !== 'youtube') return;
        try {
          const cur = typeof p.getVideoData === 'function' ? p.getVideoData() : null;
          if (cur && cur.video_id && String(cur.video_id) !== vid) return;
        } catch { /* ignore */ }
        this._ytMeta = { videoId: vid, title: meta.title, artist: meta.artist };
        this._updateDataset();
      });
    }

    _resume() {
      if (this._request) {
        if (this._reqYt && this._reqReady) {
          try { this._reqYt.playVideo(); } catch { /* ignore */ }
        }
        this._setStatus('loading', 'Reprise de la musique choisie…');
        return;
      }
      if (this.kind === 'builtin') {
        if (!this._builtinActive) this._startBuiltin();
        return;
      }
      if (this.kind === 'youtube') {
        const src = this._parsed.youtubes && this._parsed.youtubes[0];
        if (!src) return;
        if (this.yt && this.ytReady) {
          try { this.yt.playVideo(); } catch { /* ignore */ }
          this._setStatus('loading', 'Démarrage de la lecture YouTube…');
        } else if (!this._ytStarted) {
          this._startYouTube(src);
        } else {
          this._setStatus('loading', 'Chargement de la playlist YouTube…');
        }
      } else if (this.kind === 'deezer') {
        const src = this._parsed.deezers && this._parsed.deezers[0];
        if (!this.deezerTracks.length) {
          if (src) this._startDeezer(src);
          return;
        }
        const item = this.deezerTracks[this.deezerIndex];
        if (!item) { this._playDeezerTrack(); return; }
        if (item.mode === 'preview' && this.dzAudio) {
          this._playDeezerAudioElement();
          return;
        }
        if (item.mode === 'yt' && item.yt && !item.ytFailed) {
          this._playDeezerWithYt(item);
          return;
        }
        this._playDeezerTrack();
      } else if (this.kind === 'audio') {
        const a = this.audio;
        if (!a) return;
        if (!a.getAttribute('src') || a._dtlFailed) {
          this._audioFailCount = 0;
          this._loadAudioTrack(false);
        } else {
          this._playAudio();
        }
      }
    }

    _pause() {
      if (this._request && this._reqYt && this._reqReady) {
        try { this._reqYt.pauseVideo(); } catch { /* ignore */ }
      }
      if (this.kind === 'builtin') {
        this._destroyBuiltin();
        this._setStatus('paused', 'Musique en pause');
      } else if (this.kind === 'youtube') {
        if (this.yt && this.ytReady) {
          try { this.yt.pauseVideo(); } catch { /* ignore */ }
        }
        this._setStatus('paused', 'Musique en pause');
      } else if (this.kind === 'deezer') {
        if (this.ytDz && this.ytDzReady) {
          try { this.ytDz.pauseVideo(); } catch { /* ignore */ }
        }
        if (this.dzAudio) {
          try { this.dzAudio.pause(); } catch { /* ignore */ }
        }
        this._setStatus('paused', 'Musique en pause');
      } else if (this.kind === 'audio') {
        if (this.audio) {
          try { this.audio.pause(); } catch { /* ignore */ }
        }
        this._setStatus('paused', 'Musique en pause');
      } else if (this._request) {
        this._setStatus('paused', 'Musique en pause');
      }
    }

    _resumeUnderlying() {
      const idleText = this.rawUrl ? 'Musique en pause' : 'Aucune playlist configurée.';
      if (!this.wantPlay) {
        this._setStatus(this.kind === 'none' && !this.rawUrl ? 'idle' : 'paused', idleText);
        return;
      }
      if (this.kind === 'builtin') {
        if (!this._builtinActive) this._startBuiltin();
      } else if (this.kind === 'youtube') {
        const src = this._parsed.youtubes && this._parsed.youtubes[0];
        if (this.yt && this.ytReady) {
          try { this.yt.playVideo(); } catch { /* ignore */ }
          this._setStatus('loading', 'Reprise de la playlist YouTube…');
        } else if (src && !this._ytStarted) {
          this._startYouTube(src);
        }
      } else if (this.kind === 'deezer') {
        const item = this.deezerTracks[this.deezerIndex];
        if (item && item.mode === 'preview' && this.dzAudio) {
          this._playDeezerAudioElement();
        } else if (item && item.mode === 'yt' && item.yt && !item.ytFailed && this.ytDz && this.ytDzReady) {
          try { this.ytDz.playVideo(); } catch { /* ignore */ }
          this._setStatus('loading', 'Reprise de « ' + item.label + ' »…');
        } else {
          this._playDeezerTrack();
        }
      } else if (this.kind === 'audio') {
        const a = this.audio;
        if (a) {
          if (!a.getAttribute('src') || a._dtlFailed) {
            this._audioFailCount = 0;
            this._loadAudioTrack(false);
          } else {
            this._playAudio();
          }
        }
      } else {
        this._setStatus(this.rawUrl ? 'paused' : 'idle', idleText);
      }
    }

    /** Passe à la musique suivante (playlist YouTube, Deezer ou audio direct). */
    next() {
      const hadRequest = !!this._request;
      if (hadRequest) {
        this._destroyRequest();
        this._updateDataset();
      }
      if (this.kind === 'builtin') {
        if (!this.wantPlay) {
          this._setStatus('paused', 'Musique en pause');
          return;
        }
        this._destroyBuiltin();
        this._startBuiltin();
        return;
      }
      if (this.kind === 'youtube') {
        if (!this.wantPlay) {
          this._setStatus('paused', 'Musique en pause');
          return;
        }
        if (this.yt && this.ytReady) {
          const src = this._parsed.youtubes && this._parsed.youtubes[0];
          if (src && src.listId) {
            try {
              this._setStatus('loading', 'Musique suivante…');
              this.yt.nextVideo();
              return;
            } catch { /* ignore */ }
          } else {
            try {
              this.yt.seekTo(0, true);
              this.yt.playVideo();
              this._setStatus('loading', 'Redémarrage de la vidéo YouTube…');
              return;
            } catch { /* ignore */ }
          }
        }
        if (hadRequest) this._resumeUnderlying();
        return;
      }
      if (this.kind === 'deezer') {
        this._deezerNext(false);
        return;
      }
      if (this.kind === 'audio') {
        this._nextAudio(false);
        return;
      }
      if (hadRequest) {
        this._setStatus(this.rawUrl ? 'paused' : 'idle', this.rawUrl ? 'Musique en pause' : 'Aucune playlist configurée.');
      }
    }

    /** Joue le titre choisi par un viewer, puis reprend la playlist ensuite. */
    playRequest(info) {
      const req = info && typeof info === 'object' ? info : null;
      if (!req || !req.videoId || !VIDEO_ID_RE.test(String(req.videoId))) return false;
      if (!this.container) return false;
      this._destroyRequest();
      const gen = ++this._requestGen;
      const requestedBy = String(req.requestedBy || req.nickname || '').replace(/^@+/, '');
      const title = String(req.title || 'Titre');
      const author = String(req.author || '');
      const label = title + (author ? ' — ' + author : '');
      this._request = { id: String(req.id || ''), videoId: String(req.videoId), title, author, label, requestedBy };
      this._resumeAfterRequest = !!this.wantPlay && this.kind !== 'none';
      // Met la source de fond en pause pendant le titre choisi.
      if (this.kind === 'youtube' && this.yt && this.ytReady) {
        try { this.yt.pauseVideo(); } catch { /* ignore */ }
      } else if (this.kind === 'deezer') {
        if (this.ytDz && this.ytDzReady) { try { this.ytDz.pauseVideo(); } catch { /* ignore */ } }
        if (this.dzAudio) { try { this.dzAudio.pause(); } catch { /* ignore */ } }
      } else if (this.kind === 'audio' && this.audio) {
        try { this.audio.pause(); } catch { /* ignore */ }
      }
      this._updateDataset();
      this._setStatus('loading', 'Chargement du choix de ' + (requestedBy ? '@' + requestedBy : 'la musique') + ' : ' + label + '…');
      loadYouTubeApi().then((YT) => {
        if (gen !== this._requestGen || !this._request) return;
        const host = document.createElement('div');
        host.className = 'music-yt-host music-request-host';
        // Dans l'aperçu du studio, le conteneur est visible : l'iframe y est intégrée.
        this.container.appendChild(host);
        try {
          const pl = new YT.Player(host, {
            width: this.ytWidth,
            height: this.ytHeight,
            videoId: req.videoId,
            playerVars: { ...YT_PLAYER_VARS, loop: 0 },
            events: {
              onReady: (e) => {
                if (gen !== this._requestGen || !this._request) {
                  try { e.target.destroy(); } catch { /* ignore */ }
                  return;
                }
                this._reqReady = true;
                try { e.target.setVolume(Math.round(clamp01(this.volume * this.master) * 100)); } catch { /* ignore */ }
                try { e.target.playVideo(); } catch { /* ignore */ }
              },
              onStateChange: (e) => {
                if (gen !== this._requestGen || !this._request) return;
                const YTS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
                if (e.data === YTS.PLAYING) {
                  this._setStatus('playing', '🎵 ' + (requestedBy ? '@' + requestedBy + ' — ' : '') + label);
                } else if (e.data === YTS.BUFFERING) {
                  this._setStatus('loading', 'Chargement du choix de ' + (requestedBy ? '@' + requestedBy : 'la musique') + ' : ' + label + '…');
                } else if (e.data === YTS.ENDED) {
                  this._finishRequest(true);
                }
              },
              onError: () => {
                if (gen !== this._requestGen || !this._request) return;
                this._finishRequest(false);
              },
            },
          });
          this._reqYt = pl;
        } catch {
          this._finishRequest(false);
        }
      }).catch(() => {
        if (gen !== this._requestGen || !this._request) return;
        this._finishRequest(false);
      });
      return true;
    }

    _destroyRequest() {
      this._requestGen++;
      if (this._reqYt) {
        try { this._reqYt.destroy(); } catch { /* ignore */ }
      }
      this._reqYt = null;
      this._reqReady = false;
      this._request = null;
      this._resumeAfterRequest = false;
      if (this.container) {
        try { this.container.querySelectorAll('.music-request-host').forEach(el => el.remove()); } catch { /* ignore */ }
      }
    }

    _stopRequest(resume) {
      if (!this._request) return;
      const shouldResume = !!resume && !!this._resumeAfterRequest;
      const wasNone = this.kind === 'none';
      this._destroyRequest();
      this._updateDataset();
      if (shouldResume) this._resumeUnderlying();
      else if (wasNone) this._setStatus(this.rawUrl ? 'paused' : 'idle', this.rawUrl ? 'Musique en pause' : 'Aucune playlist configurée.');
    }

    _finishRequest(ok) {
      if (!this._request) return;
      const shouldResume = !!this._resumeAfterRequest;
      this._destroyRequest();
      this._updateDataset();
      if (shouldResume) {
        this._resumeUnderlying();
        if (!ok && this.kind === 'none') this._setStatus('error', 'Impossible de lire ce titre sur YouTube.');
      } else if (ok) {
        this._setStatus(this.rawUrl ? 'paused' : 'idle', this.rawUrl ? 'Musique en pause' : 'Aucune playlist configurée.');
      } else {
        this._setStatus('error', 'Impossible de lire ce titre sur YouTube.');
      }
    }

    // ── YouTube (playlist / vidéo) ──────────────────────────────────────────
    _destroyYouTube() {
      this.ytGen++;
      this.ytReady = false;
      this._ytStarted = false;
      this._ytMeta = { videoId: '', title: '', artist: '' };
      if (this._ytStopObserver) {
        try { this._ytStopObserver(); } catch { /* ignore */ }
        this._ytStopObserver = null;
      }
      if (this.yt) {
        try { this.yt.destroy(); } catch { /* ignore */ }
      }
      this.yt = null;
      if (this.container) {
        try {
          this.container.querySelectorAll('iframe, .music-yt-host').forEach(el => el.remove());
        } catch { /* ignore */ }
      }
    }

    _startYouTube(src) {
      if (!this.container) return;
      if (this.yt || (this.container && this.container.querySelector('iframe'))) {
        this._destroyYouTube();
      }
      this.kind = 'youtube';
      this._ytStarted = true;
      this.ytReady = false;
      const gen = this.ytGen;
      let mo = null;
      const stopObserver = () => {
        try { if (mo) mo.disconnect(); } catch { /* ignore */ }
        mo = null;
        this._ytStopObserver = null;
      };
      this._ytStopObserver = stopObserver;
      this._setStatus('loading', 'Chargement de la playlist YouTube…');
      loadYouTubeApi().then((YT) => {
        if (gen !== this.ytGen || this.kind !== 'youtube') { stopObserver(); return; }
        // Autorise la lecture avec son dans l'iframe YouTube (politique autoplay).
        const allowAttr = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        const fixIframe = () => {
          try {
            const f = this.container && this.container.querySelector('iframe');
            if (f) {
              f.setAttribute('allow', allowAttr);
              f.setAttribute('title', 'Musique de fond YouTube');
            }
            return !!f;
          } catch { return false; }
        };
        try {
          mo = new MutationObserver(() => {
            if (fixIframe() && mo) { mo.disconnect(); mo = null; }
          });
          mo.observe(this.container, { childList: true, subtree: true });
        } catch { /* ignore */ }
        const host = document.createElement('div');
        host.className = 'music-yt-host';
        this.container.appendChild(host);
        const playerVars = { ...YT_PLAYER_VARS };
        const config = {
          width: this.ytWidth,
          height: this.ytHeight,
          playerVars,
          events: {
            onReady: (e) => {
              if (gen !== this.ytGen) {
                try { e.target.destroy(); } catch { /* ignore */ }
                return;
              }
              this.ytReady = true;
              stopObserver();
              fixIframe();
              this._syncYtNowPlaying();
              try { e.target.setVolume(Math.round(clamp01(this.volume * this.master) * 100)); } catch { /* ignore */ }
              try { if (src.listId) e.target.setLoop(true); } catch { /* ignore */ }
              if (this.wantPlay) {
                try { e.target.playVideo(); } catch { /* ignore */ }
                this._setStatus('loading', 'Démarrage de la lecture YouTube…');
                this._armUnlock();
              } else {
                try { e.target.pauseVideo(); } catch { /* ignore */ }
                this._setStatus('paused', 'Musique en pause');
              }
            },
            onStateChange: (e) => {
              if (gen !== this.ytGen) return;
              this._syncYtNowPlaying();
              const YTS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
              if (e.data === YTS.PLAYING) {
                if (!this._request) this._setStatus('playing', this._ytLabel);
                this._syncYtNowPlaying();
              } else if (e.data === YTS.BUFFERING) {
                if (!this._request && this.status.state !== 'playing') this._setStatus('loading', 'Mise en mémoire tampon…');
              } else if (e.data === YTS.PAUSED) {
                if (!this.wantPlay && !this._request) this._setStatus('paused', 'Musique en pause');
              } else if (e.data === YTS.ENDED && this.wantPlay && !this._request) {
                try {
                  if (src.listId) e.target.playVideoAt(0);
                  else { e.target.seekTo(0, true); e.target.playVideo(); }
                } catch { /* ignore */ }
              }
            },
            onError: (e) => {
              if (gen !== this.ytGen) return;
              stopObserver();
              this._ytStarted = false;
              const reason = youtubeErrorText(e && e.data);
              setTimeout(() => {
                if (gen !== this.ytGen) return;
                this._fallbackBuiltin(reason);
              }, 0);
            },
          },
        };
        if (src.listId) {
          playerVars.listType = 'playlist';
          playerVars.list = src.listId;
          if (src.videoId) config.videoId = src.videoId;
        } else {
          playerVars.loop = 1;
          playerVars.playlist = src.videoId;
          config.videoId = src.videoId;
        }
        try {
          this.yt = new YT.Player(host, config);
        } catch {
          this._ytStarted = false;
          this._fallbackBuiltin('Impossible de lancer la playlist YouTube.');
        }
      }).catch(() => {
        if (gen !== this.ytGen || this.kind !== 'youtube') return;
        stopObserver();
        this._ytStarted = false;
        this._fallbackBuiltin('Impossible de charger le lecteur YouTube (vérifie ta connexion internet).');
      });
    }

    // ── Liens audio directs ────────────────────────────────────────────────
    _destroyAudio() {
      if (this.audio) {
        try { this.audio.pause(); } catch { /* ignore */ }
        try { this.audio.removeAttribute('src'); this.audio.load(); } catch { /* ignore */ }
        this.audio = null;
      }
      this.audioTracks = [];
      this.trackLabels = [];
      this.audioIndex = 0;
      this._audioTriedProxy = false;
      this._audioFailCount = 0;
    }

    _startAudio(tracks, labels) {
      this._destroyAudio();
      this.kind = 'audio';
      this.audioTracks = tracks.slice();
      this.trackLabels = Array.isArray(labels) ? labels.slice() : [];
      this.audioIndex = 0;
      this._audioFailCount = 0;
      this._audioTriedProxy = false;
      const a = new Audio();
      a.preload = 'auto';
      a.volume = clamp01(this.volume * this.master);
      a.addEventListener('ended', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        this._audioFailCount = 0;
        this._nextAudio(false);
      });
      a.addEventListener('playing', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        if (this._request) return;
        this._audioFailCount = 0;
        this._setStatus('playing', this._sourceLabel());
      });
      a.addEventListener('pause', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        if (!this.wantPlay && !this._request) this._setStatus('paused', 'Musique en pause');
      });
      a.addEventListener('error', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        this._handleAudioError();
      });
      this.audio = a;
      this._updateDataset();
      if (this.wantPlay) {
        this._setStatus('loading', 'Chargement de la musique…');
        this._loadAudioTrack(false);
      } else {
        this._setStatus('paused', 'Musique en pause');
      }
    }

    _loadAudioTrack(forceProxy) {
      const a = this.audio;
      if (!a || !this.audioTracks.length) return;
      const track = this.audioTracks[this.audioIndex];
      const useProxy = !!forceProxy || (location.protocol === 'https:' && /^http:\/\//i.test(track));
      if (useProxy) this._audioTriedProxy = true;
      const seq = ++this._trackSeq;
      a._dtlSeq = seq;
      a._dtlFailed = false;
      a.src = useProxy ? '/api/sound-proxy?url=' + encodeURIComponent(track) : track;
      this._updateDataset();
      if (this.wantPlay) this._playAudio();
    }

    _playAudio() {
      const a = this.audio;
      if (!a) return;
      const seq = a._dtlSeq;
      let p;
      try { p = a.play(); } catch { this._handleAudioError(a, seq); return; }
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          if (this.audio !== a || a._dtlSeq !== seq) return;
          const name = (err && err.name) || '';
          if (name === 'NotAllowedError') {
            this._armUnlock();
            this._setStatus('blocked', 'Lecture bloquée par le navigateur : clique sur la page pour lancer la musique.');
          } else if (name === 'AbortError') {
            /* changement de piste : normal */
          } else {
            this._handleAudioError(a, seq);
          }
        });
      }
    }

    _armUnlock() {
      if (this._blockedHandler) return;
      this._blockedHandler = () => {
        this._blockedHandler = null;
        this._retryAfterUnlock();
      };
      window.addEventListener('pointerdown', this._blockedHandler, { once: true, passive: true });
      window.addEventListener('keydown', this._blockedHandler, { once: true, passive: true });
    }

    _handleAudioError(el, seq) {
      const a = el || this.audio;
      if (!a || this.audio !== a) return;
      if (seq != null && a._dtlSeq !== seq) return;
      if (a._dtlFailed) return;
      a._dtlFailed = true;
      const track = this.audioTracks[this.audioIndex] || '';
      const canProxy = !this._audioTriedProxy && /^https?:\/\//i.test(track)
        && !(location.protocol === 'https:' && /^http:\/\//i.test(track));
      if (canProxy) {
        this._loadAudioTrack(true);
        return;
      }
      this._audioFailCount++;
      if (this.audioTracks.length > 1 && this._audioFailCount < this.audioTracks.length) {
        this._nextAudio(true);
      } else {
        this._fallbackBuiltin("Impossible de lire ce lien audio. Vérifie qu'il pointe vers un fichier .mp3 valide.");
      }
    }

    _nextAudio(failed) {
      if (!this.audioTracks.length) return;
      this.audioIndex = (this.audioIndex + 1) % this.audioTracks.length;
      this._audioTriedProxy = false;
      if (!failed) this._audioFailCount = 0;
      this._loadAudioTrack(false);
    }

    // ── Deezer : titres complets via YouTube, extrait 30 s en secours ──────
    _destroyDeezerYt() {
      this._ytDzGen++;
      this.ytDzReady = false;
      this._ytDzCreating = false;
      this._dzLoadedId = '';
      this._dzLoadedItem = null;
      this._dzLoadedBad = false;
      if (this.ytDz) {
        try { this.ytDz.destroy(); } catch { /* ignore */ }
      }
      this.ytDz = null;
      if (this.container) {
        try { this.container.querySelectorAll('.music-yt-dz-host').forEach(el => el.remove()); } catch { /* ignore */ }
      }
    }

    _destroyDeezerAudio() {
      this._dzAudioSeq++;
      if (this.dzAudio) {
        try { this.dzAudio.pause(); } catch { /* ignore */ }
        try { this.dzAudio.removeAttribute('src'); this.dzAudio.load(); } catch { /* ignore */ }
        this.dzAudio = null;
      }
    }

    _startDeezer(src) {
      const gen = ++this._deezerGen;
      this.kind = 'deezer';
      this.deezerInfo = null;
      this.deezerTracks = [];
      this.deezerIndex = 0;
      this._deezerFailCount = 0;
      this._destroyDeezerYt();
      this._destroyDeezerAudio();
      this._setStatus('loading', 'Chargement de la playlist Deezer…');
      const query = src.shortUrl
        || (src.kind === 'track'
          ? 'https://www.deezer.com/track/' + src.id
          : src.kind === 'album'
            ? 'https://www.deezer.com/album/' + src.id
            : 'https://www.deezer.com/playlist/' + src.id);
      fetch('/api/deezer/resolve?url=' + encodeURIComponent(query), { cache: 'no-store' })
        .then(async (res) => {
          let data = {};
          try { data = await res.json(); } catch { /* ignore */ }
          if (!res.ok) throw new Error(data.error || 'Impossible de charger la playlist Deezer.');
          return data;
        })
        .then((data) => {
          if (gen !== this._deezerGen || this.kind !== 'deezer') return;
          const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
          const tracks = rawTracks
            .filter(t => t && t.title)
            .map(t => ({
              id: String(t.id || ''),
              title: String(t.title || 'Titre'),
              artist: String(t.artist || ''),
              label: [t.artist, t.title].filter(Boolean).join(' — '),
              duration: Number(t.duration) || 0,
              hasPreview: t.hasPreview !== false && !!t.id,
              cover: String(t.cover || ''),
              yt: null,
              ytFailed: false,
              mode: '',
            }));
          if (!tracks.length) throw new Error("Aucune piste lisible dans cette playlist Deezer.");
          this.deezerInfo = {
            id: String(data.id || ''),
            kind: data.kind || 'playlist',
            title: String(data.title || 'Deezer'),
            trackCount: tracks.length,
            cover: String(data.cover || ''),
          };
          this.deezerTracks = tracks;
          this.deezerIndex = 0;
          this._updateDataset();
          if (!this.wantPlay) { this._setStatus('paused', 'Musique en pause'); return; }
          this._playDeezerTrack();
        })
        .catch((err) => {
          if (gen !== this._deezerGen || this.kind !== 'deezer') return;
          const raw = (err && err.message) || '';
          const msg = !raw || /failed to fetch|networkerror|load failed/i.test(raw)
            ? 'Impossible de joindre Deezer (vérifie ta connexion internet).'
            : raw;
          this._fallbackBuiltin(msg);
        });
    }

    _resolveDeezerYt(item) {
      if (item.yt) return Promise.resolve(item.yt);
      const q = [item.artist, item.title].filter(Boolean).join(' ').trim() || item.title;
      return fetch('/api/music/search?q=' + encodeURIComponent(q), { cache: 'no-store' })
        .then(async (res) => {
          let data = {};
          try { data = await res.json(); } catch { /* ignore */ }
          if (!res.ok || !data.ok || !data.videoId) throw new Error(data.error || 'Titre introuvable sur YouTube.');
          return {
            videoId: String(data.videoId),
            title: String(data.title || item.title),
            author: String(data.author || item.artist || ''),
            url: String(data.url || ('https://www.youtube.com/watch?v=' + data.videoId)),
          };
        });
    }

    _playDeezerTrack() {
      if (!this.deezerTracks.length) return;
      const gen = this._deezerGen;
      const item = this.deezerTracks[this.deezerIndex];
      if (!item) return;
      this._destroyDeezerAudio();
      this._updateDataset();
      if (!this.wantPlay) { this._setStatus('paused', 'Musique en pause'); return; }
      if (this._request) return;
      if (item.ytFailed) {
        this._playDeezerPreviewOrSkip(item);
        return;
      }
      if (item.yt && item.yt.videoId) {
        this._playDeezerWithYt(item);
        return;
      }
      if (this.ytDz && this.ytDzReady) {
        try { this.ytDz.pauseVideo(); } catch { /* ignore */ }
      }
      this._setStatus('loading', 'Recherche de « ' + (item.label || item.title) + ' » pour la lecture complète…');
      this._resolveDeezerYt(item).then((info) => {
        if (gen !== this._deezerGen || this.kind !== 'deezer') return;
        if (this.deezerTracks[this.deezerIndex] !== item) return;
        item.yt = info;
        if (!this.wantPlay || this._request) return;
        this._playDeezerWithYt(item);
      }).catch(() => {
        if (gen !== this._deezerGen || this.kind !== 'deezer') return;
        if (this.deezerTracks[this.deezerIndex] !== item) return;
        item.ytFailed = true;
        if (!this.wantPlay || this._request) return;
        this._playDeezerPreviewOrSkip(item);
      });
    }

    _playDeezerWithYt(item) {
      if (!this.wantPlay || this._request) return;
      const info = item.yt;
      if (!info || !info.videoId) { this._playDeezerPreviewOrSkip(item); return; }
      item.mode = 'yt';
      this._destroyDeezerAudio();
      this._updateDataset();
      if (this.ytDz && this.ytDzReady) {
        try { this.ytDz.setVolume(Math.round(clamp01(this.volume * this.master) * 100)); } catch { /* ignore */ }
        if (this._dzLoadedId !== info.videoId || this._dzLoadedBad) {
          this._dzLoadedId = info.videoId;
          this._dzLoadedItem = item;
          this._dzLoadedBad = false;
          this._setStatus('loading', 'Chargement de « ' + (item.label || item.title) + ' »…');
          try {
            this.ytDz.loadVideoById(info.videoId);
          } catch {
            item.ytFailed = true;
            this._destroyDeezerYt();
            this._playDeezerPreviewOrSkip(item);
          }
        } else {
          this._dzLoadedItem = item;
          this._setStatus('loading', 'Lecture de « ' + (item.label || item.title) + ' »…');
          try { this.ytDz.playVideo(); } catch { /* ignore */ }
        }
        return;
      }
      if (this._ytDzCreating) return;
      if (!this.container) return;
      this._ytDzCreating = true;
      const ytGen = this._ytDzGen;
      const gen = this._deezerGen;
      this._setStatus('loading', 'Chargement du lecteur YouTube…');
      loadYouTubeApi().then((YT) => {
        if (ytGen !== this._ytDzGen || gen !== this._deezerGen || this.kind !== 'deezer') return;
        this._ytDzCreating = false;
        const cur = this.deezerTracks[this.deezerIndex];
        if (!cur || cur !== item || cur.mode !== 'yt' || !cur.yt) return;
        const host = document.createElement('div');
        host.className = 'music-yt-host music-yt-dz-host';
        this.container.appendChild(host);
        this._dzLoadedId = cur.yt.videoId;
        this._dzLoadedItem = cur;
        this._dzLoadedBad = false;
        try {
          const pl = new YT.Player(host, {
            width: this.ytWidth,
            height: this.ytHeight,
            videoId: cur.yt.videoId,
            playerVars: { ...YT_PLAYER_VARS },
            events: {
              onReady: (e) => {
                if (ytGen !== this._ytDzGen || this.kind !== 'deezer' || this.ytDz !== pl) {
                  try { e.target.destroy(); } catch { /* ignore */ }
                  return;
                }
                this.ytDzReady = true;
                this._fixYtIframe(host, 'Musique Deezer YouTube');
                try { e.target.setVolume(Math.round(clamp01(this.volume * this.master) * 100)); } catch { /* ignore */ }
                if (this.wantPlay && !this._request) {
                  try { e.target.playVideo(); } catch { /* ignore */ }
                } else if (!this.wantPlay) {
                  try { e.target.pauseVideo(); } catch { /* ignore */ }
                  this._setStatus('paused', 'Musique en pause');
                }
              },
              onStateChange: (e) => {
                if (ytGen !== this._ytDzGen || this.ytDz !== pl) return;
                const YTS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
                if (e.data === YTS.PLAYING) {
                  this._deezerFailCount = 0;
                  if (!this._request) this._setStatus('playing', this._sourceLabel());
                } else if (e.data === YTS.BUFFERING) {
                  if (!this._request && this.status.state !== 'playing') this._setStatus('loading', 'Mise en mémoire tampon…');
                } else if (e.data === YTS.PAUSED) {
                  if (!this.wantPlay && !this._request) this._setStatus('paused', 'Musique en pause');
                } else if (e.data === YTS.ENDED && this.wantPlay && !this._request) {
                  const curNow = this.deezerTracks[this.deezerIndex];
                  if (curNow && curNow.mode === 'yt' && curNow === this._dzLoadedItem && curNow.yt && curNow.yt.videoId === this._dzLoadedId) {
                    this._deezerNext(false);
                  }
                }
              },
              onError: () => {
                if (ytGen !== this._ytDzGen || this.ytDz !== pl) return;
                const curNow = this.deezerTracks[this.deezerIndex];
                if (!curNow) return;
                curNow.ytFailed = true;
                curNow.mode = '';
                this._dzLoadedBad = true;
                try { pl.pauseVideo(); } catch { /* ignore */ }
                if (this.wantPlay && !this._request) this._playDeezerPreviewOrSkip(curNow);
              },
            },
          });
          this.ytDz = pl;
        } catch {
          this._ytDzCreating = false;
          cur.ytFailed = true;
          cur.mode = '';
          this._playDeezerPreviewOrSkip(cur);
        }
      }).catch(() => {
        if (ytGen !== this._ytDzGen || gen !== this._deezerGen || this.kind !== 'deezer') return;
        this._ytDzCreating = false;
        const cur = this.deezerTracks[this.deezerIndex];
        if (cur) {
          cur.ytFailed = true;
          cur.mode = '';
          this._playDeezerPreviewOrSkip(cur);
        }
      });
    }

    _fixYtIframe(root, title) {
      try {
        const f = (root && root.querySelector && root.querySelector('iframe'))
          || (this.container && this.container.querySelector('iframe'));
        if (f) {
          f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
          if (title) f.setAttribute('title', title);
        }
      } catch { /* ignore */ }
    }

    _playDeezerPreviewOrSkip(item) {
      this._destroyDeezerAudio();
      if (item && item.hasPreview && item.id) {
        this._playDeezerPreview(item);
        return;
      }
      this._deezerAdvanceAfterFailure();
    }

    _playDeezerAudioElement() {
      const a = this.dzAudio;
      if (!a) return;
      const seq = a._dtlDzSeq;
      try {
        const p = a.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (this.dzAudio !== a || a._dtlDzSeq !== seq) return;
            const name = (err && err.name) || '';
            if (name === 'NotAllowedError') {
              this._armUnlock();
              this._setStatus('blocked', 'Lecture bloquée par le navigateur : clique sur la page pour lancer la musique.');
            } else if (name !== 'AbortError') {
              this._deezerAdvanceAfterFailure();
            }
          });
        }
      } catch {
        this._deezerAdvanceAfterFailure();
      }
    }

    _playDeezerPreview(item) {
      if (!this.wantPlay || this._request) return;
      item.mode = 'preview';
      this._destroyDeezerAudio();
      const a = new Audio();
      a.preload = 'auto';
      a.volume = clamp01(this.volume * this.master);
      const seq = ++this._dzAudioSeq;
      a._dtlDzSeq = seq;
      a.addEventListener('playing', () => {
        if (this.dzAudio !== a || a._dtlDzSeq !== seq) return;
        this._deezerFailCount = 0;
        if (!this._request) this._setStatus('playing', this._sourceLabel());
      });
      a.addEventListener('pause', () => {
        if (this.dzAudio !== a || a._dtlDzSeq !== seq) return;
        if (!this.wantPlay && !this._request) this._setStatus('paused', 'Musique en pause');
      });
      a.addEventListener('ended', () => {
        if (this.dzAudio !== a || a._dtlDzSeq !== seq) return;
        this._deezerNext(false);
      });
      a.addEventListener('error', () => {
        if (this.dzAudio !== a || a._dtlDzSeq !== seq) return;
        this._deezerAdvanceAfterFailure();
      });
      this.dzAudio = a;
      this._updateDataset();
      this._setStatus('loading', "Lecture de l'extrait de « " + (item.label || item.title) + ' »…');
      a.src = '/api/deezer/preview/' + encodeURIComponent(item.id);
      this._playDeezerAudioElement();
    }

    _deezerAdvanceAfterFailure() {
      this._deezerFailCount++;
      if (this._deezerFailCount >= Math.max(1, this.deezerTracks.length)) {
        this._fallbackBuiltin("Impossible de lire cette playlist Deezer (titres introuvables sur YouTube et sans extrait).");
        return;
      }
      this._deezerNext(true);
    }

    _deezerNext(failed) {
      if (!this.deezerTracks.length) return;
      if (!failed) this._deezerFailCount = 0;
      this.deezerIndex = (this.deezerIndex + 1) % this.deezerTracks.length;
      this._destroyDeezerAudio();
      this._updateDataset();
      if (!this.wantPlay) {
        this._setStatus('paused', 'Musique en pause');
        return;
      }
      this._playDeezerTrack();
    }

    destroy() {
      this.wantPlay = false;
      this.rawUrl = '';
      if (this._unsubAudio) {
        try { this._unsubAudio(); } catch { /* ignore */ }
        this._unsubAudio = null;
      }
      this._deezerGen++;
      this.deezerInfo = null;
      this.deezerTracks = [];
      this.deezerIndex = 0;
      this._destroyRequest();
      this._destroyBuiltin();
      this._destroyYouTube();
      this._destroyDeezerYt();
      this._destroyDeezerAudio();
      this._destroyAudio();
      if (this._blockedHandler) {
        window.removeEventListener('pointerdown', this._blockedHandler);
        window.removeEventListener('keydown', this._blockedHandler);
        this._blockedHandler = null;
      }
      this.kind = 'none';
      this._setStatus('idle', 'Aucune playlist configurée.');
    }
  }

  window.LiveMusic = { Player, parseSources, parseYouTube, parseDeezer, describe };
})();
