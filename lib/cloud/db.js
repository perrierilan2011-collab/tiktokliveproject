'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const RESOLUTIONS = Object.freeze({
  '1080x1920': { width: 1080, height: 1920, label: '1080 × 1920 (Full HD)' },
  '720x1280': { width: 720, height: 1280, label: '720 × 1280 (recommandé)' },
  '540x960': { width: 540, height: 960, label: '540 × 960 (léger)' },
  '360x640': { width: 360, height: 640, label: '360 × 640 (économie)' },
});

const DEFAULT_STREAM_SETTINGS = Object.freeze({
  streamName: '',
  mode: 'single',
  singleVideoId: '',
  transition: 'cut',
  playlistLoop: true,
  resolution: '720x1280',
  fps: 30,
  bitrateKbps: 2500,
  videoCodec: 'libx264',
  preset: 'veryfast',
  audioBitrateKbps: 128,
  autoRestart: true,
  autoStart: false,
});

const FPS_CHOICES = [24, 25, 30];
const CODECS = ['libx264', 'libx265'];
const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'];
const AUDIO_BITRATES = [64, 96, 128, 160, 192];

function pickOne(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function sanitizeStreamSettings(input, base) {
  const src = input && typeof input === 'object' ? input : {};
  const def = base && typeof base === 'object' ? base : DEFAULT_STREAM_SETTINGS;
  const merged = { ...DEFAULT_STREAM_SETTINGS, ...def, ...src };
  const fpsNum = Number(merged.fps);
  const bitrateNum = Math.round(Number(merged.bitrateKbps));
  const audioNum = Number(merged.audioBitrateKbps);
  return {
    streamName: String(merged.streamName || '').trim().slice(0, 80),
    mode: pickOne(merged.mode, ['single', 'loop', 'playlist'], 'single'),
    singleVideoId: String(merged.singleVideoId || '').trim().slice(0, 80),
    transition: pickOne(merged.transition, ['cut', 'fade'], 'cut'),
    playlistLoop: merged.playlistLoop !== false,
    resolution: pickOne(String(merged.resolution || ''), Object.keys(RESOLUTIONS), '720x1280'),
    fps: pickOne(fpsNum, FPS_CHOICES, 30),
    bitrateKbps: Number.isFinite(bitrateNum) ? Math.max(500, Math.min(8000, bitrateNum)) : 2500,
    videoCodec: pickOne(merged.videoCodec, CODECS, 'libx264'),
    preset: pickOne(merged.preset, PRESETS, 'veryfast'),
    audioBitrateKbps: pickOne(audioNum, AUDIO_BITRATES, 128),
    autoRestart: merged.autoRestart !== false,
    autoStart: merged.autoStart === true,
  };
}

function nowMs() { return Date.now(); }

class CloudDB {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.dirs = {
      root: dataDir,
      videos: path.join(dataDir, 'videos'),
      thumbs: path.join(dataDir, 'thumbs'),
      sounds: path.join(dataDir, 'sounds'),
      tmp: path.join(dataDir, 'tmp'),
    };
    for (const dir of Object.values(this.dirs)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.dbPath = path.join(dataDir, 'cloud.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this._migrate();
  }

  _migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        filename TEXT NOT NULL DEFAULT '',
        thumb_filename TEXT NOT NULL DEFAULT '',
        duration REAL NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        fps REAL NOT NULL DEFAULT 0,
        has_audio INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'processing',
        progress REAL NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS playlist_items (
        video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
        position INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sounds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        filename TEXT NOT NULL DEFAULT '',
        pcm_filename TEXT NOT NULL DEFAULT '',
        duration REAL NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'processing',
        progress REAL NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT '',
        source_json TEXT NOT NULL DEFAULT '{}',
        settings_json TEXT NOT NULL DEFAULT '{}',
        started_at INTEGER NOT NULL,
        confirmed_at INTEGER,
        ended_at INTEGER,
        duration_sec REAL NOT NULL DEFAULT 0,
        restarts INTEGER NOT NULL DEFAULT 0,
        frames INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        last_bitrate_kbps REAL NOT NULL DEFAULT 0,
        last_fps REAL NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        stop_reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        level TEXT NOT NULL DEFAULT 'info',
        type TEXT NOT NULL DEFAULT 'system',
        message TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions (started_at DESC);
    `);
  }

  close() {
    try { this.db.close(); } catch { /* ignore */ }
  }

  // ── Config JSON ──────────────────────────────────────────────────────────
  getConfig(key, fallback = null) {
    try {
      const row = this.db.prepare('SELECT value FROM config WHERE key = ?').get(String(key));
      if (!row) return fallback;
      return JSON.parse(row.value);
    } catch {
      return fallback;
    }
  }

  setConfig(key, value) {
    const now = nowMs();
    this.db.prepare(`
      INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(String(key), JSON.stringify(value), now);
    return now;
  }

  getStreamSettings() {
    const stored = this.getConfig('stream_settings', null);
    return sanitizeStreamSettings(stored || {});
  }

  setStreamSettings(settings) {
    const clean = sanitizeStreamSettings(settings);
    this.setConfig('stream_settings', clean);
    return clean;
  }

  // ── Vidéos ───────────────────────────────────────────────────────────────
  _video(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      filename: row.filename,
      thumbFilename: row.thumb_filename,
      duration: Number(row.duration) || 0,
      size: Number(row.size) || 0,
      width: Number(row.width) || 0,
      height: Number(row.height) || 0,
      fps: Number(row.fps) || 0,
      hasAudio: !!row.has_audio,
      status: row.status,
      progress: Number(row.progress) || 0,
      error: row.error || '',
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  addVideo(video) {
    const now = nowMs();
    this.db.prepare(`
      INSERT INTO videos (id, name, filename, thumb_filename, duration, size, width, height, fps, has_audio, status, progress, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      video.id, video.name, video.filename || '', video.thumbFilename || '',
      Number(video.duration) || 0, Number(video.size) || 0, Number(video.width) || 0,
      Number(video.height) || 0, Number(video.fps) || 0, video.hasAudio ? 1 : 0,
      video.status || 'processing', Number(video.progress) || 0, video.error || '',
      video.createdAt || now, now,
    );
    return this.getVideo(video.id);
  }

  getVideo(id) {
    const row = this.db.prepare('SELECT * FROM videos WHERE id = ?').get(String(id || ''));
    return this._video(row);
  }

  listVideos() {
    return this.db.prepare('SELECT * FROM videos ORDER BY created_at DESC').all().map(r => this._video(r));
  }

  updateVideo(id, patch = {}) {
    const map = {
      name: 'name', filename: 'filename', thumbFilename: 'thumb_filename', duration: 'duration',
      size: 'size', width: 'width', height: 'height', fps: 'fps', hasAudio: 'has_audio',
      status: 'status', progress: 'progress', error: 'error',
    };
    const sets = [];
    const vals = [];
    for (const [key, col] of Object.entries(map)) {
      if (patch[key] !== undefined) {
        let v = patch[key];
        if (key === 'hasAudio') v = v ? 1 : 0;
        if (key === 'error') v = String(v || '').slice(0, 500);
        sets.push(`${col} = ?`);
        vals.push(v);
      }
    }
    if (!sets.length) return this.getVideo(id);
    sets.push('updated_at = ?');
    vals.push(nowMs());
    vals.push(String(id));
    this.db.prepare(`UPDATE videos SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.getVideo(id);
  }

  deleteVideo(id) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM playlist_items WHERE video_id = ?').run(String(id));
      const info = this.db.prepare('DELETE FROM videos WHERE id = ?').run(String(id));
      this._compactPlaylist();
      this.db.exec('COMMIT');
      return Number(info.changes) > 0;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  // ── Playlist ─────────────────────────────────────────────────────────────
  _compactPlaylist() {
    const rows = this.db.prepare('SELECT video_id FROM playlist_items ORDER BY position ASC, video_id ASC').all();
    const update = this.db.prepare('UPDATE playlist_items SET position = ? WHERE video_id = ?');
    rows.forEach((r, i) => update.run(i, r.video_id));
  }

  getPlaylistIds() {
    return this.db.prepare('SELECT video_id FROM playlist_items ORDER BY position ASC, video_id ASC').all().map(r => r.video_id);
  }

  setPlaylistIds(ids) {
    const clean = Array.isArray(ids) ? ids.map(String) : [];
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM playlist_items').run();
      const ins = this.db.prepare('INSERT INTO playlist_items (video_id, position) VALUES (?, ?)');
      const seen = new Set();
      let pos = 0;
      for (const id of clean) {
        if (seen.has(id)) continue;
        const row = this.db.prepare('SELECT id FROM videos WHERE id = ?').get(id);
        if (!row) continue;
        seen.add(id);
        ins.run(id, pos++);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return this.getPlaylistIds();
  }

  // ── Sons ─────────────────────────────────────────────────────────────────
  _sound(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      filename: row.filename,
      pcmFilename: row.pcm_filename,
      duration: Number(row.duration) || 0,
      size: Number(row.size) || 0,
      status: row.status,
      progress: Number(row.progress) || 0,
      error: row.error || '',
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  addSound(sound) {
    const now = nowMs();
    this.db.prepare(`
      INSERT INTO sounds (id, name, filename, pcm_filename, duration, size, status, progress, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sound.id, sound.name, sound.filename || '', sound.pcmFilename || '',
      Number(sound.duration) || 0, Number(sound.size) || 0, sound.status || 'processing',
      Number(sound.progress) || 0, sound.error || '', sound.createdAt || now, now,
    );
    return this.getSound(sound.id);
  }

  getSound(id) {
    const row = this.db.prepare('SELECT * FROM sounds WHERE id = ?').get(String(id || ''));
    return this._sound(row);
  }

  listSounds() {
    return this.db.prepare('SELECT * FROM sounds ORDER BY created_at DESC').all().map(r => this._sound(r));
  }

  updateSound(id, patch = {}) {
    const map = {
      name: 'name', filename: 'filename', pcmFilename: 'pcm_filename', duration: 'duration',
      size: 'size', status: 'status', progress: 'progress', error: 'error',
    };
    const sets = [];
    const vals = [];
    for (const [key, col] of Object.entries(map)) {
      if (patch[key] !== undefined) {
        let v = patch[key];
        if (key === 'error') v = String(v || '').slice(0, 500);
        sets.push(`${col} = ?`);
        vals.push(v);
      }
    }
    if (!sets.length) return this.getSound(id);
    sets.push('updated_at = ?');
    vals.push(nowMs());
    vals.push(String(id));
    this.db.prepare(`UPDATE sounds SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.getSound(id);
  }

  deleteSound(id) {
    const info = this.db.prepare('DELETE FROM sounds WHERE id = ?').run(String(id));
    return Number(info.changes) > 0;
  }

  // ── Sessions ─────────────────────────────────────────────────────────────
  _session(row) {
    if (!row) return null;
    const parse = (v, fb) => { try { return JSON.parse(v); } catch { return fb; } };
    return {
      id: row.id,
      status: row.status,
      mode: row.mode || '',
      source: parse(row.source_json, {}),
      settings: parse(row.settings_json, {}),
      startedAt: Number(row.started_at) || 0,
      confirmedAt: row.confirmed_at == null ? null : Number(row.confirmed_at),
      endedAt: row.ended_at == null ? null : Number(row.ended_at),
      durationSec: Number(row.duration_sec) || 0,
      restarts: Number(row.restarts) || 0,
      frames: Number(row.frames) || 0,
      bytes: Number(row.bytes) || 0,
      lastBitrateKbps: Number(row.last_bitrate_kbps) || 0,
      lastFps: Number(row.last_fps) || 0,
      lastError: row.last_error || '',
      stopReason: row.stop_reason || '',
      createdAt: Number(row.created_at) || 0,
    };
  }

  createSession(session) {
    const now = nowMs();
    this.db.prepare(`
      INSERT INTO sessions (id, status, mode, source_json, settings_json, started_at, confirmed_at, ended_at, duration_sec, restarts, frames, bytes, last_bitrate_kbps, last_fps, last_error, stop_reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      session.id, session.status || 'starting', session.mode || '',
      JSON.stringify(session.source || {}), JSON.stringify(session.settings || {}),
      session.startedAt || now, session.confirmedAt == null ? null : session.confirmedAt,
      session.endedAt == null ? null : session.endedAt, Number(session.durationSec) || 0,
      Number(session.restarts) || 0, Number(session.frames) || 0, Number(session.bytes) || 0,
      Number(session.lastBitrateKbps) || 0, Number(session.lastFps) || 0,
      String(session.lastError || ''), String(session.stopReason || ''), session.createdAt || now,
    );
    return this.getSession(session.id);
  }

  getSession(id) {
    return this._session(this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(String(id || '')));
  }

  listSessions(limit = 30) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 30));
    return this.db.prepare('SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?').all(lim).map(r => this._session(r));
  }

  updateSession(id, patch = {}) {
    const map = {
      status: 'status', mode: 'mode', source: 'source_json', settings: 'settings_json',
      startedAt: 'started_at', confirmedAt: 'confirmed_at', endedAt: 'ended_at',
      durationSec: 'duration_sec', restarts: 'restarts', frames: 'frames', bytes: 'bytes',
      lastBitrateKbps: 'last_bitrate_kbps', lastFps: 'last_fps', lastError: 'last_error',
      stopReason: 'stop_reason',
    };
    const sets = [];
    const vals = [];
    for (const [key, col] of Object.entries(map)) {
      if (patch[key] !== undefined) {
        let v = patch[key];
        if (key === 'source' || key === 'settings') v = JSON.stringify(v || {});
        if (key === 'lastError') v = String(v || '').slice(0, 1000);
        if (key === 'stopReason') v = String(v || '').slice(0, 120);
        sets.push(`${col} = ?`);
        vals.push(v);
      }
    }
    if (!sets.length) return this.getSession(id);
    vals.push(String(id));
    this.db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.getSession(id);
  }

  closeStaleSessions(now = nowMs()) {
    const info = this.db.prepare(`
      UPDATE sessions
      SET status = 'interrupted', ended_at = ?, stop_reason = 'server_restart',
          last_error = CASE WHEN last_error = '' THEN 'Serveur redémarré pendant la diffusion.' ELSE last_error END
      WHERE status IN ('starting', 'live', 'reconnecting', 'stopping')
    `).run(now);
    return Number(info.changes) || 0;
  }

  // ── Journal d'événements ─────────────────────────────────────────────────
  addEvent(level, type, message) {
    const msg = String(message || '').slice(0, 600);
    this.db.prepare('INSERT INTO events (ts, level, type, message) VALUES (?, ?, ?, ?)').run(
      nowMs(), String(level || 'info').slice(0, 16), String(type || 'system').slice(0, 32), msg,
    );
    try {
      this.db.exec('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 400)');
    } catch { /* ignore */ }
  }

  listEvents(limit = 60) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 60));
    return this.db.prepare('SELECT id, ts, level, type, message FROM events ORDER BY id DESC LIMIT ?').all(lim)
      .map(r => ({ id: r.id, ts: Number(r.ts), level: r.level, type: r.type, message: r.message }));
  }
}

module.exports = {
  CloudDB,
  RESOLUTIONS,
  DEFAULT_STREAM_SETTINGS,
  sanitizeStreamSettings,
  FPS_CHOICES,
  CODECS,
  PRESETS,
  AUDIO_BITRATES,
};
