'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const {
  CloudDB,
  RESOLUTIONS,
  DEFAULT_STREAM_SETTINGS,
  FPS_CHOICES,
  CODECS,
  PRESETS,
  AUDIO_BITRATES,
} = require('./db');
const { SecretStore } = require('./secrets');
const { resolveBinaries } = require('./bin');
const { createMetrics } = require('./metrics');
const { CloudEngine, buildDestination } = require('./engine');
const { VideoProcessor } = require('./videos');
const { SoundProcessor } = require('./sounds');

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mpg', '.mpeg', '.ts', '.flv', '.3gp', '.ogv']);
const SOUND_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm', '.opus']);

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
    this.expose = true;
  }
}

function extOf(name) {
  return path.extname(String(name || '')).toLowerCase();
}

function cleanName(raw, fallback = 'Sans titre', withExt = false) {
  let n = path.basename(String(raw || ''));
  if (!withExt) n = n.replace(/\.[^.]+$/, '');
  try {
    const decoded = Buffer.from(n, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\uFFFD')) n = decoded;
  } catch { /* garde le nom d'origine */ }
  n = n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (n || fallback).slice(0, 80);
}

function clampVolume(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.9;
  return Math.max(0, Math.min(1.5, Math.round(n * 100) / 100));
}

class CloudManager extends EventEmitter {
  constructor({ dataDir, onLog } = {}) {
    super();
    this.dataDir = path.join(dataDir || path.join(__dirname, '..', '..', 'data'), 'cloud');
    this.extraLog = typeof onLog === 'function' ? onLog : null;
    this.db = new CloudDB({ dataDir: this.dataDir });
    this.dirs = this.db.dirs;
    this.secretStore = new SecretStore({ dataDir: this.dataDir, secret: process.env.CLOUD_SECRET || '' });
    this.binaries = resolveBinaries();
    this.metrics = createMetrics(this.dataDir);

    this.settings = this.db.getStreamSettings();
    this._secrets = { rtmpUrl: '', streamKey: '' };
    try {
      const enc = this.db.getConfig('tiktok_secrets_enc', null);
      if (enc) {
        const dec = this.secretStore.decrypt(enc);
        if (dec) {
          this._secrets.rtmpUrl = typeof dec.rtmpUrl === 'string' ? dec.rtmpUrl : '';
          this._secrets.streamKey = typeof dec.streamKey === 'string' ? dec.streamKey : '';
        } else {
          console.warn('[cloud] secrets TikTok illisibles (CLOUD_SECRET changé ?)');
        }
      }
    } catch (err) {
      console.warn('[cloud] chargement secrets:', (err && err.message) || err);
    }

    this.engine = new CloudEngine({
      ffmpegPath: this.binaries.ffmpeg.path,
      tmpDir: this.dirs.tmp,
      dataDir: this.dataDir,
      onSessionPatch: (sessionId, patch) => this._patchSession(sessionId, patch),
      onLog: (level, message) => this.log(level, 'engine', message),
      onChange: () => this.emit('change'),
    });

    this.videoProcessor = new VideoProcessor({
      db: this.db,
      binaries: this.binaries,
      dirs: this.dirs,
      onLog: (level, message) => this.log(level, 'videos', message),
      onChange: () => this.emit('change'),
    });
    this.soundProcessor = new SoundProcessor({
      db: this.db,
      binaries: this.binaries,
      dirs: this.dirs,
      onLog: (level, message) => this.log(level, 'soundboard', message),
      onChange: () => this.emit('change'),
    });

    // Sessions restées actives après un redémarrage du serveur : jamais
    // affichées comme en direct tant que FFmpeg n'a pas reconfirmé.
    const stale = this.db.closeStaleSessions(Date.now());
    if (stale > 0) {
      this.log('warn', 'system', `${stale} session(s) interrompue(s) par le redémarrage du serveur.`);
    }

    this._lastDiskWarnAt = 0;
    this._lastBusyErrorLog = 0;
    this._monitorTimer = setInterval(() => {
      try {
        this.metrics.sampleCpu();
        this._healthMonitor();
      } catch { /* ignore */ }
    }, 2500);
    if (this._monitorTimer.unref) this._monitorTimer.unref();

    this._autoStartTimer = null;
    if (this.settings.autoStart) {
      this._autoStartTimer = setTimeout(() => {
        this._autoStartTimer = null;
        if (this.settings.autoStart && !this.engine.isBusy()) {
          this.startStream({ automatic: true }).catch(err => {
            this.log('warn', 'system', 'Démarrage automatique impossible : ' + ((err && err.message) || err));
          });
        }
      }, 1800);
      if (this._autoStartTimer.unref) this._autoStartTimer.unref();
    }
  }

  // ── Journal / diffusion d'événements ────────────────────────────────────
  _redact(text) {
    let out = String(text || '');
    try {
      if (this._secrets.streamKey) out = out.split(this._secrets.streamKey).join('***');
      if (this._secrets.rtmpUrl) out = out.split(this._secrets.rtmpUrl).join('rtmp://***');
    } catch { /* ignore */ }
    return out.replace(/rtmps?:\/\/[^\s'"`]+/gi, 'rtmp://***');
  }

  log(level, type, message) {
    const msg = this._redact(message).slice(0, 600);
    try { this.db.addEvent(level, type, msg); } catch { /* ignore */ }
    if (this.extraLog && level === 'error') {
      try { this.extraLog(msg); } catch { /* ignore */ }
    }
    this.emit('change');
  }

  _patchSession(sessionId, patch) {
    if (!sessionId) return;
    let existing;
    try { existing = this.db.getSession(sessionId); } catch { existing = null; }
    if (!existing) return;
    const clean = { ...patch };
    if (clean.status === 'live') {
      // Conserve la première confirmation de la session pour l'historique.
      if (existing.confirmedAt != null) clean.confirmedAt = existing.confirmedAt;
      else if (!clean.confirmedAt) clean.confirmedAt = Date.now();
    }
    if (clean.status === 'ended' || clean.status === 'error' || clean.status === 'interrupted') {
      if (clean.endedAt == null) clean.endedAt = Date.now();
    }
    try { this.db.updateSession(sessionId, clean); } catch (err) {
      console.warn('[cloud] session patch:', (err && err.message) || err);
    }
    this.emit('change');
  }

  _healthMonitor() {
    const now = Date.now();
    const disk = this.metrics.disk();
    if (disk && disk.percent >= 92 && now - this._lastDiskWarnAt > 30 * 60 * 1000) {
      this._lastDiskWarnAt = now;
      this.log('warn', 'system', `Stockage presque plein (${disk.percent} % utilisés sur ${disk.totalLabel}).`);
    }
    if (!this.binaries.ffmpeg.available && now - this._lastBusyErrorLog > 10 * 60 * 1000) {
      this._lastBusyErrorLog = now;
      this.log('error', 'system', 'FFmpeg est introuvable sur le serveur : la diffusion est impossible.');
    }
  }

  // ── Authentification admin (optionnelle via CLOUD_ADMIN_TOKEN) ───────────
  get authRequired() {
    return !!String(process.env.CLOUD_ADMIN_TOKEN || '').trim();
  }

  verifyAdminToken(candidate) {
    const expected = String(process.env.CLOUD_ADMIN_TOKEN || '').trim();
    if (!expected) return true;
    const given = String(candidate || '');
    if (!given) return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(expected).digest();
    try { return crypto.timingSafeEqual(a, b); } catch { return false; }
  }

  _cookieSig(exp) {
    const key = crypto.createHash('sha256').update('dtl-cloud-cookie:' + String(process.env.CLOUD_ADMIN_TOKEN || '')).digest();
    return crypto.createHmac('sha256', key).update(String(exp)).digest('base64url');
  }

  createSessionCookie() {
    if (!this.authRequired) return null;
    const exp = Date.now() + 7 * 24 * 3600 * 1000;
    return `${exp}.${this._cookieSig(exp)}`;
  }

  verifySessionCookie(value) {
    if (!this.authRequired) return true;
    const raw = String(value || '');
    const dot = raw.indexOf('.');
    if (dot <= 0) return false;
    const exp = Number(raw.slice(0, dot));
    const sig = raw.slice(dot + 1);
    if (!Number.isFinite(exp) || exp < Date.now()) return false;
    const expected = this._cookieSig(exp);
    try {
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch { return false; }
  }

  // ── Snapshots ────────────────────────────────────────────────────────────
  _publicConfig() {
    let updatedAt = 0;
    try { updatedAt = Number(this.db.getConfig('tiktok_config_updated_at', 0)) || 0; } catch { updatedAt = 0; }
    return {
      hasRtmpUrl: !!this._secrets.rtmpUrl,
      hasStreamKey: !!this._secrets.streamKey,
      streamName: this.settings.streamName || '',
      updatedAt,
    };
  }

  _engineSnapshot() {
    const snap = this.engine.snapshot();
    const activeSession = snap.sessionId ? this.db.getSession(snap.sessionId) : null;
    return { ...snap, activeSession };
  }

  snapshot() {
    const serverMetrics = this.metrics.snapshot();
    const engine = this._engineSnapshot();
    let sessions = [];
    let events = [];
    try { sessions = this.db.listSessions(25); } catch { /* ignore */ }
    try { events = this.db.listEvents(70); } catch { /* ignore */ }
    return {
      available: true,
      now: Date.now(),
      authRequired: this.authRequired,
      engine,
      config: this._publicConfig(),
      settings: { ...this.settings },
      playlistIds: this.db.getPlaylistIds(),
      videos: this.db.listVideos(),
      sounds: this.db.listSounds(),
      sessions,
      events,
      server: {
        ...serverMetrics,
        ffmpeg: {
          available: this.binaries.ffmpeg.available,
          version: this.binaries.ffmpeg.version,
        },
        ffprobe: {
          available: this.binaries.ffprobe.available,
          version: this.binaries.ffprobe.version,
        },
        runtime: {
          container: (() => { try { return fs.existsSync('/.dockerenv'); } catch { return false; } })(),
          platform: process.platform,
        },
        oracle: {
          configured: !!String(process.env.OCI_HOST || '').trim(),
          host: String(process.env.OCI_HOST || '').trim() || os.hostname(),
          region: String(process.env.OCI_REGION || '').trim(),
        },
        limits: {
          maxVideoMb: Math.max(1, Number(process.env.CLOUD_MAX_VIDEO_MB) || 1024),
          maxSoundMb: Math.max(1, Number(process.env.CLOUD_MAX_SOUND_MB) || 25),
        },
      },
      options: {
        resolutions: Object.entries(RESOLUTIONS).map(([value, r]) => ({ value, label: r.label, width: r.width, height: r.height })),
        fps: FPS_CHOICES,
        codecs: CODECS,
        presets: PRESETS,
        audioBitrates: AUDIO_BITRATES,
      },
    };
  }

  healthSummary() {
    const engine = this.engine.snapshot();
    return {
      ok: !!(this.binaries.ffmpeg.available && this.binaries.ffprobe.available),
      cloud: true,
      time: Date.now(),
      ffmpeg: this.binaries.ffmpeg.available,
      ffprobe: this.binaries.ffprobe.available,
      engine: engine.status,
      live: engine.live,
    };
  }

  // ── Configuration TikTok (secrets côté serveur uniquement) ───────────────
  updateTikTokConfig(body = {}) {
    const src = body && typeof body === 'object' ? body : {};
    const changed = [];
    const prevUrl = this._secrets.rtmpUrl;
    const prevKey = this._secrets.streamKey;

    if (src.clearRtmpUrl === true) {
      if (this._secrets.rtmpUrl) { this._secrets.rtmpUrl = ''; changed.push('URL RTMP'); }
    } else if (src.rtmpUrl !== undefined && src.rtmpUrl !== null) {
      const url = String(src.rtmpUrl).trim();
      if (url) {
        if (url.length > 500 || /[\s\u0000-\u001f]/.test(url) || !/^rtmps?:\/\/[^\s/]+/i.test(url)) {
          throw new HttpError(400, "L'URL RTMP doit commencer par rtmp:// ou rtmps:// (sans espaces).");
        }
        if (url !== this._secrets.rtmpUrl) { this._secrets.rtmpUrl = url; changed.push('URL RTMP'); }
      }
    }

    if (src.clearStreamKey === true) {
      if (this._secrets.streamKey) { this._secrets.streamKey = ''; changed.push('clé de stream'); }
    } else if (src.streamKey !== undefined && src.streamKey !== null) {
      const key = String(src.streamKey).trim();
      if (key) {
        if (key.length > 500 || /[\s\u0000-\u001f]/.test(key)) {
          throw new HttpError(400, 'La clé de stream ne doit pas contenir d\'espaces ni de caractères de contrôle.');
        }
        if (key !== this._secrets.streamKey) { this._secrets.streamKey = key; changed.push('clé de stream'); }
      }
    }

    if (src.streamName !== undefined && src.streamName !== null) {
      const name = String(src.streamName).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
      if (name !== this.settings.streamName) {
        this.settings = { ...this.settings, streamName: name };
        this.db.setStreamSettings(this.settings);
        changed.push('nom de la diffusion');
      }
    }

    if (!changed.length) {
      return { ok: true, config: this._publicConfig(), restartRequired: false, changed: [] };
    }

    const secretsChanged = prevUrl !== this._secrets.rtmpUrl || prevKey !== this._secrets.streamKey;
    if (secretsChanged) {
      try {
        this.db.setConfig('tiktok_secrets_enc', this.secretStore.encrypt({
          rtmpUrl: this._secrets.rtmpUrl,
          streamKey: this._secrets.streamKey,
        }));
        this.db.setConfig('tiktok_config_updated_at', Date.now());
      } catch (err) {
        // Ne jamais laisser un secret en clair dans un log d'erreur.
        throw new HttpError(500, 'Impossible d\'enregistrer la configuration TikTok de façon sécurisée.');
      }
    }
    const restartRequired = secretsChanged && this.engine.isBusy();
    this.log('info', 'config', 'Configuration TikTok mise à jour (' + changed.join(', ') + ').');
    this.emit('change');
    return { ok: true, config: this._publicConfig(), restartRequired, changed };
  }

  // ── Paramètres de diffusion ──────────────────────────────────────────────
  updateStreamSettings(patch = {}) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = { ...this.settings };
    const fail = (msg) => { throw new HttpError(400, msg); };
    let playlistChanged = false;
    let playlistIds = null;

    if (src.streamName !== undefined && src.streamName !== null) {
      next.streamName = String(src.streamName).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    }
    if (src.mode !== undefined) {
      if (!['single', 'loop', 'playlist'].includes(src.mode)) fail('Mode de lecture invalide.');
      next.mode = src.mode;
    }
    if (src.singleVideoId !== undefined) {
      next.singleVideoId = String(src.singleVideoId || '').trim();
    }
    if (src.transition !== undefined) {
      if (!['cut', 'fade'].includes(src.transition)) fail('Transition invalide.');
      next.transition = src.transition;
    }
    if (src.playlistLoop !== undefined) next.playlistLoop = !!src.playlistLoop;
    if (src.resolution !== undefined) {
      if (!RESOLUTIONS[String(src.resolution)]) fail('Résolution invalide.');
      next.resolution = String(src.resolution);
    }
    if (src.fps !== undefined) {
      const fps = Number(src.fps);
      if (!FPS_CHOICES.includes(fps)) fail('FPS invalide (24, 25 ou 30).');
      next.fps = fps;
    }
    if (src.bitrateKbps !== undefined) {
      const br = Math.round(Number(src.bitrateKbps));
      if (!Number.isFinite(br) || br < 500 || br > 8000) fail('Débit vidéo invalide (500 à 8000 kbps).');
      next.bitrateKbps = br;
    }
    if (src.videoCodec !== undefined) {
      if (!CODECS.includes(src.videoCodec)) fail('Codec vidéo invalide.');
      next.videoCodec = src.videoCodec;
    }
    if (src.preset !== undefined) {
      if (!PRESETS.includes(src.preset)) fail('Préréglage d\'encodage invalide.');
      next.preset = src.preset;
    }
    if (src.audioBitrateKbps !== undefined) {
      const ab = Number(src.audioBitrateKbps);
      if (!AUDIO_BITRATES.includes(ab)) fail('Débit audio invalide.');
      next.audioBitrateKbps = ab;
    }
    if (src.autoRestart !== undefined) next.autoRestart = !!src.autoRestart;
    if (src.autoStart !== undefined) next.autoStart = !!src.autoStart;

    if (next.mode === 'playlist' && next.transition === 'fade' && next.playlistLoop) {
      fail("La transition « fondu » n'est pas compatible avec la lecture en boucle d'une playlist. Choisis la coupe franche ou désactive la boucle.");
    }

    if (next.singleVideoId) {
      const v = this.db.getVideo(next.singleVideoId);
      if (!v || v.status !== 'ready') {
        fail("La vidéo sélectionnée n'existe pas ou n'est pas encore prête.");
      }
    }

    if (src.playlist !== undefined) {
      if (!Array.isArray(src.playlist)) fail('Playlist invalide.');
      const ids = [];
      const seen = new Set();
      for (const rawId of src.playlist) {
        const id = String(rawId || '').trim();
        if (!id || seen.has(id)) continue;
        const v = this.db.getVideo(id);
        if (!v || v.status !== 'ready') fail(`La vidéo « ${v ? v.name : id} » n'est pas prête pour la playlist.`);
        seen.add(id);
        ids.push(id);
      }
      playlistIds = ids;
      playlistChanged = JSON.stringify(ids) !== JSON.stringify(this.db.getPlaylistIds());
    }

    const beforeJson = JSON.stringify(this.settings);
    const beforePlaylist = this.db.getPlaylistIds();
    const clean = this.db.setStreamSettings(next);
    this.settings = clean;
    if (playlistIds) this.db.setPlaylistIds(playlistIds);
    const playlistNow = this.db.getPlaylistIds();
    const afterJson = JSON.stringify(clean);
    const effectiveChanged = beforeJson !== afterJson || JSON.stringify(beforePlaylist) !== JSON.stringify(playlistNow) || playlistChanged;
    const streamAffecting = ['mode', 'singleVideoId', 'transition', 'playlistLoop', 'resolution', 'fps', 'bitrateKbps', 'videoCodec', 'preset', 'audioBitrateKbps'].some(k => src[k] !== undefined);
    const restartRequired = !!(this.engine.isBusy() && (streamAffecting || playlistChanged));
    if (effectiveChanged) {
      this.log('info', 'config', 'Paramètres de diffusion mis à jour' + (restartRequired ? ' (redémarrage requis pour les appliquer au LIVE en cours).' : '.'));
    }
    this.emit('change');
    return { ok: true, settings: { ...this.settings }, playlistIds: playlistNow, restartRequired };
  }

  // ── Vidéos ───────────────────────────────────────────────────────────────
  importVideo({ tempPath, originalName }) {
    if (!this.binaries.ffmpeg.available || !this.binaries.ffprobe.available) {
      try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
      throw new HttpError(503, 'FFmpeg et ffprobe doivent être installés sur le serveur pour importer des vidéos.');
    }
    if (!tempPath || !fs.existsSync(tempPath)) throw new HttpError(400, 'Fichier vidéo manquant.');
    const id = 'vid-' + crypto.randomBytes(6).toString('hex');
    const name = cleanName(originalName, 'Vidéo');
    let originalSize = 0;
    try { originalSize = fs.statSync(tempPath).size; } catch { /* ignore */ }
    this.db.addVideo({
      id, name, status: 'processing', progress: 0, size: originalSize,
      filename: '', thumbFilename: '', width: 0, height: 0, duration: 0, fps: 0,
      hasAudio: false, error: '', createdAt: Date.now(),
    });
    this.videoProcessor.enqueue(id, tempPath);
    this.log('info', 'videos', `Import vidéo lancé : ${name}.`);
    this.emit('change');
    return this.db.getVideo(id);
  }

  renameVideo(id, name) {
    const video = this.db.getVideo(id);
    if (!video) throw new HttpError(404, 'Vidéo introuvable.');
    const clean = cleanName(name, '', true);
    if (!clean || clean.length < 1) throw new HttpError(400, 'Le nom de la vidéo ne peut pas être vide.');
    if (clean.length > 80) throw new HttpError(400, 'Le nom de la vidéo est trop long (80 caractères maximum).');
    const updated = this.db.updateVideo(id, { name: clean.slice(0, 80) });
    this.log('info', 'videos', `Vidéo renommée : ${updated.name}.`);
    this.emit('change');
    return updated;
  }

  deleteVideo(id) {
    const video = this.db.getVideo(id);
    if (!video) throw new HttpError(404, 'Vidéo introuvable.');
    if (this.engine.isBusy()) {
      const usedByPlan = this.engine.plan && this.engine.plan.videoIds && this.engine.plan.videoIds.includes(id);
      const usedBySettings = this.settings.singleVideoId === id || this.db.getPlaylistIds().includes(id);
      if (usedByPlan || usedBySettings) {
        throw new HttpError(409, "Impossible de supprimer cette vidéo : elle est utilisée par la diffusion en cours. Arrête le LIVE d'abord.");
      }
    }
    if (this.settings.singleVideoId === id) {
      this.settings = { ...this.settings, singleVideoId: '' };
      this.db.setStreamSettings(this.settings);
    }
    this.videoProcessor.cancel(id);
    this.db.deleteVideo(id);
    const files = [];
    if (video.filename) files.push(path.join(this.dirs.videos, path.basename(video.filename)));
    if (video.thumbFilename) files.push(path.join(this.dirs.thumbs, path.basename(video.thumbFilename)));
    for (const f of files) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ } }
    this.log('info', 'videos', `Vidéo supprimée : ${video.name}.`);
    this.emit('change');
    return { ok: true, removed: id };
  }

  getVideoFile(id) {
    const video = this.db.getVideo(id);
    if (!video || !video.filename || video.status !== 'ready') return null;
    const file = path.join(this.dirs.videos, path.basename(video.filename));
    try { if (!fs.existsSync(file)) return null; } catch { return null; }
    return { path: file, video };
  }

  getVideoThumb(id) {
    const video = this.db.getVideo(id);
    if (!video || !video.thumbFilename) return null;
    const file = path.join(this.dirs.thumbs, path.basename(video.thumbFilename));
    try { if (!fs.existsSync(file)) return null; } catch { return null; }
    return { path: file, video };
  }

  // ── Soundboard ───────────────────────────────────────────────────────────
  importSound({ tempPath, originalName }) {
    if (!this.binaries.ffmpeg.available || !this.binaries.ffprobe.available) {
      try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
      throw new HttpError(503, 'FFmpeg et ffprobe doivent être installés sur le serveur pour importer des sons.');
    }
    if (!tempPath || !fs.existsSync(tempPath)) throw new HttpError(400, 'Fichier audio manquant.');
    const id = 'snd-' + crypto.randomBytes(6).toString('hex');
    const name = cleanName(originalName, 'Son');
    const ext = extOf(originalName) || '.mp3';
    let originalSize = 0;
    try { originalSize = fs.statSync(tempPath).size; } catch { /* ignore */ }
    this.db.addSound({
      id, name, status: 'processing', progress: 0, size: originalSize,
      filename: '', pcmFilename: '', duration: 0, error: '', createdAt: Date.now(),
    });
    this.soundProcessor.enqueue(id, tempPath, ext);
    this.log('info', 'soundboard', `Import son lancé : ${name}.`);
    this.emit('change');
    return this.db.getSound(id);
  }

  renameSound(id, name) {
    const sound = this.db.getSound(id);
    if (!sound) throw new HttpError(404, 'Son introuvable.');
    const clean = cleanName(name, '', true);
    if (!clean) throw new HttpError(400, 'Le nom du son ne peut pas être vide.');
    const updated = this.db.updateSound(id, { name: clean.slice(0, 80) });
    this.log('info', 'soundboard', `Son renommé : ${updated.name}.`);
    this.emit('change');
    return updated;
  }

  deleteSound(id) {
    const sound = this.db.getSound(id);
    if (!sound) throw new HttpError(404, 'Son introuvable.');
    this.soundProcessor.cancel(id);
    this.db.deleteSound(id);
    const files = [];
    if (sound.filename) files.push(path.join(this.dirs.sounds, path.basename(sound.filename)));
    if (sound.pcmFilename) files.push(path.join(this.dirs.sounds, path.basename(sound.pcmFilename)));
    for (const f of files) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ } }
    this.log('info', 'soundboard', `Son supprimé : ${sound.name}.`);
    this.emit('change');
    return { ok: true, removed: id };
  }

  playSound(id, { volume } = {}) {
    const sound = this.db.getSound(id);
    if (!sound) throw new HttpError(404, 'Son introuvable.');
    if (sound.status !== 'ready' || !sound.pcmFilename) throw new HttpError(409, "Ce son n'est pas encore prêt.");
    if (!this.engine.canAcceptSound()) {
      throw new HttpError(409, "Le LIVE n'est pas confirmé en direct : impossible d'envoyer un son pour le moment.");
    }
    const pcmPath = path.join(this.dirs.sounds, path.basename(sound.pcmFilename));
    let buf;
    try { buf = fs.readFileSync(pcmPath); } catch {
      throw new HttpError(500, 'Fichier audio du soundboard introuvable sur le serveur.');
    }
    const vol = clampVolume(volume === undefined ? 0.9 : volume);
    const res = this.engine.playPcm(buf, { volume: vol, name: sound.name });
    if (!res.ok) throw new HttpError(409, res.error || 'Lecture du son impossible.');
    this.log('info', 'soundboard', `Son envoyé dans le LIVE : ${sound.name}.`);
    this.emit('change');
    return { ok: true, queued: res.queued, name: sound.name, duration: sound.duration };
  }

  getSoundFile(id) {
    const sound = this.db.getSound(id);
    if (!sound || !sound.filename || sound.status !== 'ready') return null;
    const file = path.join(this.dirs.sounds, path.basename(sound.filename));
    try { if (!fs.existsSync(file)) return null; } catch { return null; }
    return { path: file, sound };
  }

  // ── Contrôle du LIVE ────────────────────────────────────────────────────
  _buildPlan() {
    if (!this.binaries.ffmpeg.available) {
      throw new HttpError(503, 'FFmpeg est introuvable sur le serveur : installe-le ou configure FFMPEG_PATH.');
    }
    const rtmpUrl = this._secrets.rtmpUrl;
    const streamKey = this._secrets.streamKey;
    if (!rtmpUrl || !streamKey) {
      throw new HttpError(400, "Configuration TikTok incomplète : renseigne l'URL RTMP et la clé de stream avant de démarrer le LIVE.");
    }
    const s = this.settings;
    const videoPaths = [];
    const videoIds = [];
    const durations = [];
    const names = [];
    let finiteSource = false;
    let sourceLabel = '';

    const checkVideo = (id) => {
      const video = this.db.getVideo(id);
      if (!video) throw new HttpError(400, 'La vidéo sélectionnée pour la diffusion est introuvable.');
      if (video.status !== 'ready' || !video.filename) {
        throw new HttpError(400, `La vidéo « ${video.name} » n'est pas encore prête pour la diffusion.`);
      }
      const file = path.join(this.dirs.videos, path.basename(video.filename));
      if (!fs.existsSync(file)) throw new HttpError(400, `Le fichier de la vidéo « ${video.name} » est introuvable sur le serveur.`);
      return { video, file };
    };

    if (s.mode === 'playlist') {
      if (s.transition === 'fade' && s.playlistLoop) {
        throw new HttpError(400, "Transition fondu + boucle de playlist n'est pas pris en charge. Choisis la coupe franche ou désactive la boucle.");
      }
      const ids = this.db.getPlaylistIds();
      if (!ids.length) throw new HttpError(400, "La playlist est vide : ajoute au moins une vidéo avant de démarrer le LIVE.");
      for (const id of ids) {
        const { video, file } = checkVideo(id);
        videoIds.push(id);
        videoPaths.push(file);
        durations.push(video.duration);
        names.push(video.name);
      }
      finiteSource = !s.playlistLoop;
      sourceLabel = `la playlist (${names.length} vidéo${names.length > 1 ? 's' : ''}${s.playlistLoop ? ', en boucle' : ''})`;
    } else {
      if (!s.singleVideoId) throw new HttpError(400, 'Choisis une vidéo à diffuser (ou une playlist).');
      const { video, file } = checkVideo(s.singleVideoId);
      videoIds.push(s.singleVideoId);
      videoPaths.push(file);
      durations.push(video.duration);
      names.push(video.name);
      finiteSource = s.mode === 'single';
      sourceLabel = `« ${video.name} »${s.mode === 'loop' ? ' (en boucle)' : ''}`;
    }

    const sessionId = 'live-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const startedAt = Date.now();
    return {
      sessionId,
      startedAt,
      mode: s.mode,
      settings: { ...s },
      secrets: { rtmpUrl, streamKey },
      destination: buildDestination(rtmpUrl, streamKey),
      videoPaths,
      videoDurations: durations,
      videoIds,
      finiteSource,
      threads: Math.max(0, Number(process.env.CLOUD_FFMPEG_THREADS) || 0),
      meta: {
        mode: s.mode,
        transition: s.transition,
        playlistLoop: s.playlistLoop,
        sourceLabel,
        videoNames: names,
        resolution: s.resolution,
        fps: s.fps,
        bitrateKbps: s.bitrateKbps,
      },
    };
  }

  async startStream({ automatic = false } = {}) {
    if (this.engine.isBusy()) {
      const msg = this.engine.status === 'stopping'
        ? "Un arrêt est en cours : réessaie dans un instant."
        : 'Une diffusion est déjà en cours. Arrête-la ou redémarre-la.';
      throw new HttpError(409, msg);
    }
    if (this.engine.status === 'stopping') throw new HttpError(409, "Un arrêt est en cours : réessaie dans un instant.");
    const plan = this._buildPlan();
    const sourceMeta = { label: plan.meta.sourceLabel, mode: plan.mode, videoIds: plan.videoIds, names: plan.meta.videoNames };
    try {
      this.db.createSession({
        id: plan.sessionId,
        status: 'starting',
        mode: plan.mode,
        source: sourceMeta,
        settings: { ...this.settings },
        startedAt: plan.startedAt,
      });
    } catch (err) {
      throw new HttpError(500, 'Impossible de créer la session de diffusion.');
    }
    this.log('info', 'stream', `Démarrage du LIVE ${automatic ? '(automatique) ' : ''}: ${plan.meta.sourceLabel}, ${this.settings.resolution} @ ${this.settings.fps} i/s, ${this.settings.bitrateKbps} kbps.`);
    try {
      this.engine.start(plan);
    } catch (err) {
      this.db.updateSession(plan.sessionId, {
        status: 'error', endedAt: Date.now(), lastError: this._redact(err.message || 'Erreur de démarrage'),
        stopReason: 'error',
      });
      this.log('error', 'stream', 'Échec du démarrage : ' + ((err && err.message) || err));
      throw new HttpError(err.statusCode || 500, (err && err.message) || 'Impossible de démarrer la diffusion.');
    }
    this.emit('change');
    return this.snapshot();
  }

  async stopStream() {
    if (!this.engine.isBusy()) {
      return { snapshot: this.snapshot(), alreadyStopped: true };
    }
    await this.engine.stop('user');
    return { snapshot: this.snapshot(), alreadyStopped: false };
  }

  async restartStream() {
    if (this.engine.isBusy()) {
      if (this.engine.status === 'stopping') throw new HttpError(409, "Un arrêt est déjà en cours.");
      if (this.engine.plan) {
        // Plan reconstruit avec les réglages actuels : un redémarrage manuel
        // doit appliquer les changements enregistrés pendant le LIVE.
        const plan = this._buildPlan();
        await this.engine.restartNow(plan);
        return { snapshot: this.snapshot(), restarted: true };
      }
    }
    const snapshot = await this.startStream();
    return { snapshot, restarted: false };
  }

  shutdown() {
    if (this._autoStartTimer) { clearTimeout(this._autoStartTimer); this._autoStartTimer = null; }
    if (this._monitorTimer) { clearInterval(this._monitorTimer); this._monitorTimer = null; }
    try { this.engine.shutdown(); } catch { /* ignore */ }
    try { this.videoProcessor.shutdown(); } catch { /* ignore */ }
    try { this.soundProcessor.shutdown(); } catch { /* ignore */ }
    try { this.db.close(); } catch { /* ignore */ }
  }
}

module.exports = { CloudManager, HttpError, VIDEO_EXT, SOUND_EXT, cleanName };
