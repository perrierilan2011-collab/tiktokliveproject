/* Musique de fond (playlist YouTube / YouTube Music, playlist Deezer ou liens
   audio directs) partagée par l'overlay et l'aperçu du studio.
   - YouTube : API IFrame officielle (playlist ou vidéo en boucle, volume 0–100).
   - Deezer : API publique via le serveur (/api/deezer/resolve + /api/deezer/preview/:id),
     extraits MP3 officiels de 30 s lus en séquence et en boucle.
   - Audio direct : <audio> séquentiel (plusieurs liens = playlist), boucle auto.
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
    const invalid = [];
    const unsupported = [];
    for (const tok of tokens) {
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
    if (youtubes.length) kind = 'youtube';
    else if (deezers.length) kind = 'deezer';
    else if (audios.length) kind = 'audio';
    return { kind, youtubes, deezers, audios, invalid, unsupported };
  }

  function describe(text) {
    const parsed = parseSources(text);
    const hasText = String(text || '').trim().length > 0;
    const kinds = [];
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
      const labels = { youtube: 'YouTube', deezer: 'Deezer', audio: 'audio direct' };
      message = 'Mélange de liens (' + kinds.map(k => labels[k]).join(' + ') + ') : seul le type ' + labels[parsed.kind] + ' est lu (garde un seul type de lien).';
    } else if (parsed.kind === 'youtube') {
      message = parsed.youtubes[0].listId ? 'Playlist YouTube détectée ✓' : 'Vidéo YouTube détectée ✓';
    } else if (parsed.kind === 'deezer') {
      const dz = parsed.deezers[0];
      if (dz.shortUrl) message = 'Lien Deezer détecté ✓ (extraits de 30 s)';
      else if (dz.kind === 'playlist') message = 'Playlist Deezer détectée ✓ (extraits de 30 s)';
      else if (dz.kind === 'track') message = 'Titre Deezer détecté ✓ (extrait de 30 s)';
      else message = 'Album Deezer détecté ✓ (extraits de 30 s)';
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

  class Player {
    constructor(options) {
      const o = options || {};
      this.container = o.container || null;
      this.onStatus = typeof o.onStatus === 'function' ? o.onStatus : null;
      this.ytWidth = o.ytWidth || 200;
      this.ytHeight = o.ytHeight || 200;
      this.volume = 0.4;
      this.enabled = true;
      this.rawUrl = '';
      this.kind = 'none';
      this.wantPlay = false;
      this._parsed = { kind: 'none', youtubes: [], deezers: [], audios: [], invalid: [], unsupported: [] };
      // YouTube
      this.yt = null;
      this.ytReady = false;
      this.ytGen = 0;
      this._ytStarted = false;
      this._ytLabel = 'Lecture YouTube';
      // Audio direct / Deezer (même lecteur <audio> séquentiel)
      this.audio = null;
      this.audioTracks = [];
      this.trackLabels = [];
      this.audioIndex = 0;
      this._trackSeq = 0;
      this._audioTriedProxy = false;
      this._audioFailCount = 0;
      this._blockedHandler = null;
      this.deezerInfo = null;
      this._deezerGen = 0;
      this.status = { state: 'idle', message: 'Aucune playlist configurée.' };
      this._updateDataset();
    }

    _sourceLabel() {
      if (this.kind === 'youtube') return this._ytLabel;
      if (this.kind === 'deezer') {
        if (!this.audioTracks.length) return this.deezerInfo && this.deezerInfo.title ? 'Deezer : ' + this.deezerInfo.title : 'Deezer';
        const label = this.trackLabels[this.audioIndex] || '';
        const base = this.audioTracks.length > 1
          ? 'Playlist Deezer ' + (this.audioIndex + 1) + '/' + this.audioTracks.length
          : 'Extrait Deezer';
        return label ? base + ' — ' + label : base;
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
      if (!c || !c.dataset) return;
      c.dataset.musicState = this.status.state;
      c.dataset.musicMessage = this.status.message || '';
      c.dataset.musicKind = this.kind;
      c.dataset.musicEnabled = this.enabled ? '1' : '0';
      c.dataset.musicVolume = String(Math.round(this.volume * 100));
      c.dataset.musicTrack = (this.kind === 'audio' || this.kind === 'deezer') && this.audioTracks.length
        ? (this.audioIndex + 1) + '/' + this.audioTracks.length
        : '';
      c.dataset.musicSource = this._sourceLabel();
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

    /** Applique les réglages { url, volume (0–1), enabled } (idempotent). */
    apply(settings) {
      const s = settings && typeof settings === 'object' ? settings : {};
      const raw = typeof s.url === 'string' ? s.url : '';
      const vol = clamp01(s.volume == null ? 0.4 : s.volume);
      const enabled = s.enabled == null ? true : !!s.enabled;
      this.enabled = enabled;

      const volChanged = Math.abs(vol - this.volume) > 0.0005;
      if (volChanged) {
        this.volume = vol;
        this._applyVolume();
      }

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
      this._updateDataset();
    }

    _applyVolume() {
      if (this.kind === 'youtube') {
        if (this.yt && this.ytReady) {
          try { this.yt.setVolume(Math.round(this.volume * 100)); } catch { /* ignore */ }
        }
      } else if ((this.kind === 'audio' || this.kind === 'deezer') && this.audio) {
        try { this.audio.volume = this.volume; } catch { /* ignore */ }
      }
      this._updateDataset();
    }

    _rebuild(parsed) {
      this._deezerGen++;
      this.deezerInfo = null;
      this._destroyYouTube();
      this._destroyAudio();
      this._parsed = parsed;

      if (parsed.kind === 'youtube' && parsed.youtubes.length) {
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

    _resume() {
      if (this.kind === 'youtube') {
        const src = this._parsed.youtubes && this._parsed.youtubes[0];
        if (!src) return;
        if (this.yt && this.ytReady) {
          try { this.yt.playVideo(); } catch { /* ignore */ }
          this._setStatus('loading', 'Démarrage de la lecture YouTube…');
        } else if (!this._ytStarted) {
          this._startYouTube(src);
        } else {
          // API encore en cours de chargement : onReady lancera playVideo.
          this._setStatus('loading', 'Chargement de la playlist YouTube…');
        }
      } else if (this.kind === 'deezer') {
        const src = this._parsed.deezers && this._parsed.deezers[0];
        if (!src) return;
        const a = this.audio;
        if (!a || !this.audioTracks.length) {
          this._startDeezer(src);
          return;
        }
        if (!a.getAttribute('src') || a._dtlFailed) {
          this._audioFailCount = 0;
          this._loadAudioTrack(false);
        } else {
          this._playAudio();
        }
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
      if (this.kind === 'youtube') {
        if (this.yt && this.ytReady) {
          try { this.yt.pauseVideo(); } catch { /* ignore */ }
        }
        this._setStatus('paused', 'Musique en pause');
      } else if (this.kind === 'audio' || this.kind === 'deezer') {
        if (this.audio) {
          try { this.audio.pause(); } catch { /* ignore */ }
        }
        this._setStatus('paused', 'Musique en pause');
      }
    }

    // ── YouTube ─────────────────────────────────────────────────────────────
    _destroyYouTube() {
      this.ytGen++;
      this.ytReady = false;
      this._ytStarted = false;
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
        const playerVars = {
          autoplay: 0, controls: 0, disablekb: 1, fs: 0, playsinline: 1,
          rel: 0, modestbranding: 1, iv_load_policy: 3,
        };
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
              try { e.target.setVolume(Math.round(this.volume * 100)); } catch { /* ignore */ }
              try { if (src.listId) e.target.setLoop(true); } catch { /* ignore */ }
              if (this.wantPlay) {
                try { e.target.playVideo(); } catch { /* ignore */ }
                this._setStatus('loading', 'Démarrage de la lecture YouTube…');
                this._armUnlock();
              } else {
                this._setStatus('paused', 'Musique en pause');
              }
            },
            onStateChange: (e) => {
              if (gen !== this.ytGen) return;
              const YTS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
              if (e.data === YTS.PLAYING) {
                this._setStatus('playing', this._ytLabel);
              } else if (e.data === YTS.BUFFERING) {
                if (this.status.state !== 'playing') this._setStatus('loading', 'Mise en mémoire tampon…');
              } else if (e.data === YTS.PAUSED) {
                if (!this.wantPlay) this._setStatus('paused', 'Musique en pause');
              } else if (e.data === YTS.ENDED && this.wantPlay) {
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
              this._setStatus('error', youtubeErrorText(e && e.data));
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
          this._setStatus('error', 'Impossible de lancer la playlist YouTube.');
        }
      }).catch(() => {
        if (gen !== this.ytGen || this.kind !== 'youtube') return;
        stopObserver();
        this._ytStarted = false;
        this._setStatus('error', 'Impossible de charger le lecteur YouTube (vérifie ta connexion internet).');
      });
    }

    // ── Liens audio directs et playlists Deezer ────────────────────────────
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

    _startDeezer(src) {
      const gen = ++this._deezerGen;
      this.kind = 'deezer';
      this.deezerInfo = null;
      this._destroyAudio();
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
          const tracks = (Array.isArray(data.tracks) ? data.tracks : [])
            .filter(t => t && t.id && t.hasPreview !== false);
          if (!tracks.length) throw new Error("Aucun extrait lisible dans cette playlist Deezer.");
          this.deezerInfo = {
            id: String(data.id || ''),
            kind: data.kind || 'playlist',
            title: String(data.title || 'Deezer'),
            trackCount: tracks.length,
          };
          const urls = tracks.map(t => '/api/deezer/preview/' + encodeURIComponent(t.id));
          const labels = tracks.map(t => [t.artist, t.title].filter(Boolean).join(' — '));
          this._startAudio(urls, 'deezer', labels);
        })
        .catch((err) => {
          if (gen !== this._deezerGen || this.kind !== 'deezer') return;
          const raw = (err && err.message) || '';
          const msg = !raw || /failed to fetch|networkerror|load failed/i.test(raw)
            ? 'Impossible de joindre Deezer (vérifie ta connexion internet).'
            : raw;
          this._setStatus('error', msg);
        });
    }

    _startAudio(tracks, kind, labels) {
      this.kind = kind === 'deezer' ? 'deezer' : 'audio';
      this.audioTracks = tracks.slice();
      this.trackLabels = Array.isArray(labels) ? labels.slice() : [];
      this.audioIndex = 0;
      this._audioFailCount = 0;
      this._audioTriedProxy = false;
      const a = new Audio();
      a.preload = 'auto';
      a.volume = this.volume;
      a.addEventListener('ended', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        this._audioFailCount = 0;
        this._nextAudio(false);
      });
      a.addEventListener('playing', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        this._audioFailCount = 0;
        this._setStatus('playing', this._sourceLabel());
      });
      a.addEventListener('pause', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        if (!this.wantPlay) this._setStatus('paused', 'Musique en pause');
      });
      a.addEventListener('error', () => {
        if (this.audio !== a || a._dtlSeq !== this._trackSeq) return;
        this._handleAudioError();
      });
      this.audio = a;
      this._updateDataset();
      if (this.wantPlay) {
        this._setStatus('loading', this.kind === 'deezer' ? 'Chargement des extraits Deezer…' : 'Chargement de la musique…');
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
        if (!this.wantPlay) return;
        if (this.kind === 'youtube') {
          if (this.yt && this.ytReady) { try { this.yt.playVideo(); } catch { /* ignore */ } }
        } else if (this.kind === 'audio' || this.kind === 'deezer') {
          this._playAudio();
        }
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
      } else if (this.kind === 'deezer') {
        this._setStatus('error', "Impossible de lire les extraits Deezer. Vérifie le lien de la playlist puis réessaie.");
      } else {
        this._setStatus('error', "Impossible de lire ce lien audio. Vérifie qu'il pointe vers un fichier .mp3 valide.");
      }
    }

    _nextAudio(failed) {
      if (!this.audioTracks.length) return;
      this.audioIndex = (this.audioIndex + 1) % this.audioTracks.length;
      this._audioTriedProxy = false;
      if (!failed) this._audioFailCount = 0;
      this._loadAudioTrack(false);
    }

    destroy() {
      this.wantPlay = false;
      this.rawUrl = '';
      this._deezerGen++;
      this.deezerInfo = null;
      this._destroyYouTube();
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
