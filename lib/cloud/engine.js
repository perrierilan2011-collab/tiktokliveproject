'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { RESOLUTIONS } = require('./db');

const PCM_SAMPLE_RATE = 44100;
const PCM_CHANNELS = 2;
const PCM_FRAME_MS = 20;
const PCM_FRAME_SAMPLES = Math.round((PCM_SAMPLE_RATE * PCM_FRAME_MS) / 1000); // 882
const PCM_FRAME_BYTES = PCM_FRAME_SAMPLES * PCM_CHANNELS * 2;
const MAX_ACTIVE_SOUNDS = 8;

function clampNum(n, min, max, fb) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fb;
  return Math.max(min, Math.min(max, v));
}

function concatQuote(filePath) {
  const norm = path.resolve(filePath).replace(/\\/g, '/');
  return "'" + norm.replace(/'/g, "'\\''") + "'";
}

function buildDestination(rtmpUrl, streamKey) {
  const base = String(rtmpUrl || '').trim().replace(/\/+$/, '');
  const key = String(streamKey || '').trim().replace(/^\/+/, '');
  return base + '/' + key;
}

function makeRedactor(rtmpUrl, streamKey) {
  const rtmp = String(rtmpUrl || '').trim();
  const key = String(streamKey || '').trim();
  const destination = buildDestination(rtmp, key);
  return (text) => {
    let out = String(text || '');
    if (key) out = out.split(key).join('***');
    if (rtmp) out = out.split(rtmp).join('rtmp://***');
    if (destination) out = out.split(destination).join('rtmp://***');
    out = out.replace(/rtmps?:\/\/[^\s'"`]+/gi, 'rtmp://***');
    return out;
  };
}

class CloudEngine {
  constructor({
    ffmpegPath,
    tmpDir,
    dataDir,
    onSessionPatch,
    onLog,
    onChange,
    options,
  }) {
    this.ffmpegPath = ffmpegPath;
    this.tmpDir = tmpDir;
    this.dataDir = dataDir;
    this.onSessionPatch = typeof onSessionPatch === 'function' ? onSessionPatch : () => {};
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
    const opts = options || {};
    this.startTimeoutMs = Math.max(5000, Number(process.env.CLOUD_START_TIMEOUT_MS) || opts.startTimeoutMs || 25000);
    this.stallTimeoutMs = Math.max(5000, Number(process.env.CLOUD_STALL_TIMEOUT_MS) || opts.stallTimeoutMs || 15000);
    this.maxConsecutiveRestarts = Math.max(1, Number(process.env.CLOUD_MAX_RESTARTS) || opts.maxConsecutiveRestarts || 10);
    this.stopGraceMs = Math.max(500, Number(process.env.CLOUD_STOP_GRACE_MS) || opts.stopGraceMs || 4000);

    this.status = 'idle'; // idle | starting | live | reconnecting | stopping | error
    this.child = null;
    this.pid = null;
    this.plan = null;
    this.sessionId = null;
    this.startedAt = null;
    this.attemptStartedAt = null;
    this.confirmedAt = null;
    this.liveSince = null;
    this.reconnectAt = null;
    this.restarts = 0;
    this.consecutiveFailures = 0;
    this.lastError = '';
    this.currentMeta = null;
    this.stderrTail = [];
    this.progress = this._emptyProgress();
    this._lastProgressAt = 0;
    this._progressBlock = {};
    this._attemptSeq = 0;
    this._restartTimer = null;
    this._stopRequested = null; // 'user' | 'restart' | 'shutdown'
    this._manualRestart = false;
    this._pendingPlan = null;
    this._tempFiles = new Set();
    this._stopFeeder = null;
    this._activeSounds = [];
    this._lastPersistAt = 0;
    this._lastConfirmCheck = 0;
    this._destroyed = false;

    this._watchdog = setInterval(() => this._onWatchdog(), 2000);
    if (this._watchdog.unref) this._watchdog.unref();
  }

  _emptyProgress() {
    return {
      frame: 0,
      fps: 0,
      bitrateKbps: 0,
      sizeBytes: 0,
      outTimeSec: 0,
      speed: 0,
      dupFrames: 0,
      dropFrames: 0,
    };
  }

  _redact(text) {
    if (!this.plan || !this.plan.redact) return String(text || '');
    return this.plan.redact(text);
  }

  isBusy() {
    return !!this.plan || !!this.child || ['starting', 'live', 'reconnecting', 'stopping'].includes(this.status);
  }

  isStreamingConfirmed() {
    return this.status === 'live' && !!this.child;
  }

  canAcceptSound() {
    return this.status === 'live' && !!this.child && !!this.child.stdin && !this.child.stdin.destroyed;
  }

  snapshot() {
    return {
      status: this.status,
      live: this.isStreamingConfirmed(),
      sessionId: this.sessionId,
      pid: this.child ? this.child.pid : null,
      startedAt: this.startedAt,
      attemptStartedAt: this.attemptStartedAt,
      confirmedAt: this.confirmedAt,
      liveSince: this.liveSince,
      reconnectAt: this.reconnectAt,
      restarts: this.restarts,
      consecutiveFailures: this.consecutiveFailures,
      maxConsecutiveRestarts: this.maxConsecutiveRestarts,
      lastError: this.lastError || '',
      progress: { ...this.progress, updatedAt: this._lastProgressAt || null },
      meta: this.currentMeta ? { ...this.currentMeta } : null,
      activeSounds: this._activeSounds.length,
    };
  }

  // ── Démarrage d'une session ───────────────────────────────────────────────
  start(plan) {
    if (this._destroyed) throw new Error('Moteur de diffusion arrêté.');
    if (this.isBusy()) {
      const err = new Error('Une diffusion est déjà en cours.');
      err.statusCode = 409;
      throw err;
    }
    if (!plan || !plan.sessionId) throw new Error('Session de diffusion invalide.');
    if (!this.ffmpegPath) {
      const err = new Error('FFmpeg est introuvable sur le serveur.');
      err.statusCode = 503;
      throw err;
    }
    this._clearRestartTimer();
    this.plan = plan;
    this.plan.redact = plan.redact || makeRedactor(plan.secrets && plan.secrets.rtmpUrl, plan.secrets && plan.secrets.streamKey);
    this.sessionId = plan.sessionId;
    this.startedAt = plan.startedAt || Date.now();
    this.restarts = 0;
    this.consecutiveFailures = 0;
    this.lastError = '';
    this.currentMeta = plan.meta || null;
    this._stopRequested = null;
    this._manualRestart = false;
    this._pendingPlan = null;
    this._spawnAttempt();
    return this.snapshot();
  }

  // ── Arrêt ────────────────────────────────────────────────────────────────
  async stop(reason = 'user') {
    if (!this.isBusy()) {
      return this.snapshot();
    }
    if (this.status === 'error' || this.status === 'idle') return this.snapshot();
    const sessionId = this.sessionId;
    const wasStopping = this.status === 'stopping';
    this._clearRestartTimer();
    this._manualRestart = false;
    this._pendingPlan = null;
    this._stopRequested = reason;
    this.reconnectAt = null;

    if (!this.child) {
      // En attente de reconnexion : aucun processus à arrêter.
      if (sessionId) {
        this._finalizeSession(sessionId, {
          status: 'ended',
          endedAt: Date.now(),
          durationSec: this._elapsedSec(),
          stopReason: reason,
          lastError: this.lastError || '',
        });
        this.onLog('info', 'LIVE arrêté.');
      }
      this.status = 'idle';
      this.lastError = '';
      this._clearPlan();
      this.onChange();
      return this.snapshot();
    }

    if (!wasStopping) {
      this.status = 'stopping';
      this.onChange();
    }
    await this._terminateChild(this.child, this.stopGraceMs);
    return this.snapshot();
  }

  async shutdown() {
    this._destroyed = true;
    this._clearRestartTimer();
    this._manualRestart = false;
    this._stopRequested = 'shutdown';
    const child = this.child;
    if (child) {
      try { this._stopFeeder && this._stopFeeder(); } catch { /* ignore */ }
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    if (this._watchdog) clearInterval(this._watchdog);
    this.child = null;
    this.pid = null;
    this._activeSounds = [];
    for (const f of this._tempFiles) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
    }
    this._tempFiles.clear();
  }

  // ── Redémarrage manuel ───────────────────────────────────────────────────
  _sessionFieldsForPlan(plan) {
    const meta = (plan && plan.meta) || {};
    return {
      mode: (plan && plan.mode) || '',
      source: {
        label: meta.sourceLabel || '',
        mode: (plan && plan.mode) || '',
        videoIds: (plan && plan.videoIds) || [],
        names: meta.videoNames || [],
      },
      settings: { ...((plan && plan.settings) || {}) },
    };
  }

  _applyPendingPlan() {
    const next = this._pendingPlan;
    this._pendingPlan = null;
    if (!next) return null;
    next.sessionId = this.sessionId;
    next.startedAt = this.startedAt;
    this.plan = next;
    this.currentMeta = next.meta ? { ...next.meta } : null;
    return this._sessionFieldsForPlan(next);
  }

  async restartNow(nextPlan) {
    if (!this.plan || !this.sessionId) {
      const err = new Error("Aucune diffusion active à redémarrer.");
      err.statusCode = 409;
      throw err;
    }
    if (this.status === 'stopping') {
      const err = new Error('Un arrêt est déjà en cours.');
      err.statusCode = 409;
      throw err;
    }
    if (nextPlan && typeof nextPlan === 'object') {
      this._pendingPlan = {
        ...nextPlan,
        sessionId: this.sessionId,
        startedAt: this.startedAt,
        redact: nextPlan.redact || makeRedactor(nextPlan.secrets && nextPlan.secrets.rtmpUrl, nextPlan.secrets && nextPlan.secrets.streamKey),
      };
    }
    this._clearRestartTimer();
    this.reconnectAt = null;
    if (this.child) {
      this._manualRestart = true;
      this._stopRequested = 'restart';
      if (this.status !== 'starting' && this.status !== 'live') {
        this.status = 'stopping';
      }
      this.onChange();
      await this._terminateChild(this.child, this.stopGraceMs);
      return this.snapshot();
    }
    // En attente de reconnexion automatique : on relance tout de suite,
    // avec les nouveaux réglages éventuels (plan reconstruit).
    const applied = this._applyPendingPlan();
    this.restarts += 1;
    this.consecutiveFailures = 0;
    this.lastError = '';
    this._stopRequested = null;
    const sessionId = this.sessionId;
    this.status = 'starting';
    this.onSessionPatch(sessionId, {
      status: 'starting',
      restarts: this.restarts,
      lastError: '',
      ...(applied || {}),
    });
    this.onLog('info', 'Redémarrage manuel de la diffusion…');
    this.onChange();
    this._spawnAttempt();
    return this.snapshot();
  }

  // ── Son intégré au flux (PCM via stdin, mélangé par FFmpeg) ───────────────
  playPcm(buffer, { volume = 1, name = '' } = {}) {
    if (!this.canAcceptSound()) {
      return { ok: false, error: "Le LIVE n'est pas en direct confirmé : impossible d'envoyer un son." };
    }
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
      return { ok: false, error: 'Son invalide.' };
    }
    if (this._activeSounds.length >= MAX_ACTIVE_SOUNDS) {
      return { ok: false, error: 'Trop de sons simultanés : attends une seconde.' };
    }
    const usable = Math.floor(buffer.length / 4) * 4;
    if (usable <= 0) return { ok: false, error: 'Son vide.' };
    this._activeSounds.push({
      buf: buffer.subarray(0, usable),
      offset: 0,
      volume: clampNum(volume, 0, 1.5, 1),
      name: String(name || '').slice(0, 60),
    });
    this.onChange();
    return { ok: true, queued: this._activeSounds.length };
  }

  // ── Construction de la commande FFmpeg ───────────────────────────────────
  _buildAttempt(plan) {
    const s = plan.settings;
    const res = RESOLUTIONS[s.resolution] || RESOLUTIONS['720x1280'];
    const width = res.width;
    const height = res.height;
    const fps = s.fps;
    const videos = plan.videoPaths || [];
    if (!videos.length) throw new Error('Aucune vidéo prête pour la diffusion.');

    const tempFiles = [];
    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-progress', 'pipe:1',
      '-nostats',
    ];

    const scalePad = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
    const useFade = s.transition === 'fade' && s.mode === 'playlist' && videos.length > 1;
    let videoMap = '[vout]';
    let audioMap = '[aout]';
    let audioInputIndex = 0;
    let filterComplex = '';

    if (useFade) {
      const durations = (plan.videoDurations || []).map(d => Number(d) || 0);
      const minDur = Math.min(...durations.filter(d => d > 0), 10);
      const trans = Math.max(0.08, Math.min(0.5, minDur / 4));
      for (let i = 0; i < videos.length; i++) {
        args.push('-re', '-i', videos[i]);
      }
      audioInputIndex = videos.length;
      args.push('-thread_queue_size', '4', '-f', 's16le', '-ar', String(PCM_SAMPLE_RATE), '-ac', String(PCM_CHANNELS), '-i', 'pipe:0');
      const parts = [];
      for (let i = 0; i < videos.length; i++) {
        parts.push(
          `[${i}:v]fps=${fps},${scalePad},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`,
        );
        parts.push(
          `[${i}:a]aresample=${PCM_SAMPLE_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`,
        );
      }
      let resultDur = durations[0] > 0 ? durations[0] : 10;
      let vCur = 'v0';
      let aCur = 'a0';
      for (let i = 1; i < videos.length; i++) {
        const offset = Math.max(0, resultDur - trans);
        const vNext = `vx${i}`;
        const aNext = `ax${i}`;
        parts.push(`[${vCur}][v${i}]xfade=transition=fade:duration=${trans.toFixed(3)}:offset=${offset.toFixed(3)}[${vNext}]`);
        parts.push(`[${aCur}][a${i}]acrossfade=d=${trans.toFixed(3)}:c1=tri:c2=tri[${aNext}]`);
        const d = durations[i] > 0 ? durations[i] : 10;
        resultDur = offset + d;
        vCur = vNext;
        aCur = aNext;
      }
      parts.push(`[${audioInputIndex}:a]aresample=${PCM_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[sb]`);
      parts.push(`[${vCur}]null[vout]`);
      parts.push(`[${aCur}][sb]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`);
      filterComplex = parts.join(';');
    } else if (s.mode === 'playlist') {
      let listPath = '';
      if (plan.playlistFile) {
        listPath = plan.playlistFile;
      } else {
        const lines = videos.map(p => `file ${concatQuote(p)}`);
        // Le demuxer concat attend une dernière ligne "file ..." valide.
        const content = lines.join('\n') + '\n';
        listPath = path.join(this.tmpDir, `playlist-${plan.sessionId}-${this._attemptSeq + 1}.txt`);
        fs.mkdirSync(this.tmpDir, { recursive: true });
        fs.writeFileSync(listPath, content, 'utf8');
        tempFiles.push(listPath);
      }
      args.push('-re');
      if (s.playlistLoop) args.push('-stream_loop', '-1');
      args.push('-f', 'concat', '-safe', '0', '-i', listPath);
      audioInputIndex = 1;
      args.push('-thread_queue_size', '4', '-f', 's16le', '-ar', String(PCM_SAMPLE_RATE), '-ac', String(PCM_CHANNELS), '-i', 'pipe:0');
      filterComplex = [
        `[0:v]${scalePad},fps=${fps},format=yuv420p[vout]`,
        `[0:a]aresample=${PCM_SAMPLE_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo[abase]`,
        `[1:a]aresample=${PCM_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[sb]`,
        `[abase][sb]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`,
      ].join(';');
    } else {
      // Vidéo unique (une fois) ou en boucle.
      args.push('-re');
      if (s.mode === 'loop') args.push('-stream_loop', '-1');
      args.push('-i', videos[0]);
      audioInputIndex = 1;
      args.push('-thread_queue_size', '4', '-f', 's16le', '-ar', String(PCM_SAMPLE_RATE), '-ac', String(PCM_CHANNELS), '-i', 'pipe:0');
      filterComplex = [
        `[0:v]${scalePad},fps=${fps},format=yuv420p[vout]`,
        `[0:a]aresample=${PCM_SAMPLE_RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo[abase]`,
        `[1:a]aresample=${PCM_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[sb]`,
        `[abase][sb]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`,
      ].join(';');
    }

    args.push('-filter_complex', filterComplex);
    args.push('-map', videoMap, '-map', audioMap);

    const bitrate = Math.max(500, Number(s.bitrateKbps) || 2500);
    const codec = s.videoCodec === 'libx265' ? 'libx265' : 'libx264';
    args.push('-c:v', codec, '-preset', s.preset || 'veryfast');
    if (codec === 'libx264') args.push('-profile:v', 'high');
    args.push(
      '-pix_fmt', 'yuv420p',
      '-b:v', `${bitrate}k`,
      '-maxrate', `${bitrate}k`,
      '-bufsize', `${bitrate * 2}k`,
      '-r', String(fps),
      '-g', String(fps * 2),
      '-keyint_min', String(fps),
      '-sc_threshold', '0',
    );
    if (plan.threads) args.push('-threads', String(plan.threads));
    const audioBitrate = Number(s.audioBitrateKbps) || 128;
    args.push(
      '-c:a', 'aac',
      '-b:a', `${audioBitrate}k`,
      '-ar', String(PCM_SAMPLE_RATE),
      '-ac', String(PCM_CHANNELS),
      '-max_muxing_queue_size', '1024',
      '-f', 'flv',
      '-flvflags', 'no_duration_filesize',
      plan.destination,
    );
    return { args, tempFiles, useFade };
  }

  _spawnAttempt() {
    const plan = this.plan;
    if (!plan) return;
    if (this.child) {
      // Invariant : jamais deux processus FFmpeg simultanément pour une session.
      try { this.child.kill('SIGKILL'); } catch { /* ignore */ }
      this.child = null;
      this.pid = null;
    }
    this._clearRestartTimer();
    const attemptSeq = ++this._attemptSeq;
    this.status = 'starting';
    this.confirmedAt = null;
    this.liveSince = null;
    this.attemptStartedAt = Date.now();
    this.reconnectAt = null;
    this._lastProgressAt = 0;
    this._lastPersistAt = 0;
    this._progressBlock = {};
    this.stderrTail = [];
    this.progress = this._emptyProgress();
    this._lastAttemptTempFiles = [];

    let built;
    try {
      built = this._buildAttempt(plan);
    } catch (err) {
      this._onAttemptFailure(plan.sessionId, (err && err.message) || 'Préparation FFmpeg impossible.');
      return;
    }
    this._lastAttemptTempFiles = built.tempFiles;
    for (const f of built.tempFiles) this._tempFiles.add(f);

    this.onChange();
    if (this._lastPersistAt === 0) {
      this.onSessionPatch(plan.sessionId, { status: 'starting', lastError: '' });
    }

    let child;
    try {
      child = spawn(this.ffmpegPath, built.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      this._onAttemptFailure(plan.sessionId, this._redact((err && err.message) || 'Impossible de lancer FFmpeg.'));
      return;
    }
    this.child = child;
    this.pid = child.pid || null;
    this._handledExitSeq = null;

    child.once('error', (err) => {
      if (this.child !== child || attemptSeq !== this._attemptSeq) return;
      const msg = this._redact((err && err.message) || 'Erreur de lancement FFmpeg.');
      // Un échec de spawn peut ne pas émettre 'exit' : on traite comme une sortie.
      this._handleChildExit(child, attemptSeq, -1, null, msg);
    });
    child.once('exit', (code, signal) => {
      this._handleChildExit(child, attemptSeq, code, signal, null);
    });

    this._startFeeder(child);

    let outBuf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      outBuf += chunk;
      let idx;
      while ((idx = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, idx).replace(/\r$/, '');
        outBuf = outBuf.slice(idx + 1);
        this._handleProgressLine(attemptSeq, line);
      }
    });

    let errBuf = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      errBuf += chunk;
      let idx;
      while ((idx = errBuf.indexOf('\n')) >= 0) {
        const line = errBuf.slice(0, idx).replace(/\r$/, '');
        errBuf = errBuf.slice(idx + 1);
        this._pushStderrLine(line);
      }
      if (errBuf.length > 4000) { this._pushStderrLine(errBuf.slice(0, 2000)); errBuf = errBuf.slice(2000); }
    });
  }

  _pushStderrLine(line) {
    // Messages informatifs connus de FFmpeg (sans rapport avec une erreur).
    if (/Thread message queue blocking|Guessed Channel Layout/i.test(line)) return;
    const ln = this._redact(String(line || '').trim());
    if (!ln) return;
    this.stderrTail.push(ln);
    if (this.stderrTail.length > 30) this.stderrTail.shift();
  }

  _lastStderrSummary() {
    const lines = this.stderrTail.filter(l => l && !/^\s*$/.test(l));
    if (!lines.length) return '';
    const meaningful = lines.filter(l => /error|fail|refus|refused|denied|invalid|unable|impossible|broken|reset|timed out|timeout|could not|no such|introuvable|not found|closed/i.test(l));
    const chosen = (meaningful.length ? meaningful : lines).slice(-3).join(' | ');
    return chosen.length > 320 ? chosen.slice(0, 317) + '…' : chosen;
  }

  _handleProgressLine(attemptSeq, line) {
    if (attemptSeq !== this._attemptSeq) return;
    const eq = line.indexOf('=');
    if (eq < 0) return;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    this._progressBlock[key] = value;
    if (key !== 'progress') return;
    const block = this._progressBlock;
    this._progressBlock = {};
    this._applyProgress(attemptSeq, block, value);
  }

  _applyProgress(attemptSeq, block, progressTag) {
    if (attemptSeq !== this._attemptSeq || !this.plan) return;
    const now = Date.now();
    const frame = parseInt(block.frame, 10);
    const frames = Number.isFinite(frame) ? Math.max(0, frame) : this.progress.frame;
    const fpsVal = parseFloat(block.fps);
    const bitrateVal = parseFloat(block.bitrate);
    const sizeVal = parseInt(block.total_size, 10);
    let outTimeSec = 0;
    if (block.out_time_us && Number.isFinite(parseFloat(block.out_time_us))) {
      outTimeSec = parseFloat(block.out_time_us) / 1e6;
    } else if (block.out_time_ms && Number.isFinite(parseFloat(block.out_time_ms))) {
      outTimeSec = parseFloat(block.out_time_ms) / 1e6;
    } else if (block.out_time) {
      const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(block.out_time);
      if (m) outTimeSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    }
    const speedVal = parseFloat(String(block.speed || '').replace(/x$/i, ''));
    const dup = parseInt(block.dup_frames, 10);
    const drop = parseInt(block.drop_frames, 10);
    this.progress = {
      frame: Math.max(0, frames),
      fps: Number.isFinite(fpsVal) ? Math.round(fpsVal * 10) / 10 : 0,
      bitrateKbps: Number.isFinite(bitrateVal) ? Math.round(bitrateVal * 10) / 10 : 0,
      sizeBytes: Number.isFinite(sizeVal) ? Math.max(0, sizeVal) : this.progress.sizeBytes,
      outTimeSec: Math.max(0, outTimeSec),
      speed: Number.isFinite(speedVal) ? Math.round(speedVal * 100) / 100 : 0,
      dupFrames: Number.isFinite(dup) ? dup : 0,
      dropFrames: Number.isFinite(drop) ? drop : 0,
    };
    this._lastProgressAt = now;

    // Confirmation réelle : FFmpeg a encodé et écrit des images vers la sortie.
    if (this.status === 'starting' && this.progress.frame > 0 && this.progress.outTimeSec > 0) {
      this.status = 'live';
      this.confirmedAt = now;
      this.liveSince = now;
      this.consecutiveFailures = 0;
      this.lastError = '';
      const sessionId = this.sessionId;
      if (sessionId) {
        this.onSessionPatch(sessionId, { status: 'live', confirmedAt: this.confirmedAt });
      }
      const label = (this.plan.meta && this.plan.meta.sourceLabel) || 'la playlist';
      this.onLog('info', `LIVE confirmé : FFmpeg diffuse ${label} en direct.`);
      this.onChange();
    }

    // Persistance légère des métriques (sans écrire à chaque bloc).
    if (now - this._lastPersistAt >= 1500) {
      this._lastPersistAt = now;
      const sessionId = this.sessionId;
      if (sessionId) {
        this.onSessionPatch(sessionId, {
          frames: this.progress.frame,
          bytes: this.progress.sizeBytes,
          lastBitrateKbps: this.progress.bitrateKbps,
          lastFps: this.progress.fps,
          durationSec: this._elapsedSec(),
        });
      }
    }
    if (progressTag === 'end') {
      // Le processus va se terminer naturellement.
    }
    this.onChange();
  }

  _startFeeder(child) {
    this._activeSounds = [];
    const stdin = child.stdin;
    if (!stdin) return;
    const silence = Buffer.alloc(PCM_FRAME_BYTES);
    let stopped = false;
    let waitingDrain = false;
    let timer = null;
    let nextFrameAt = 0;

    const renderFrame = () => {
      if (!this._activeSounds.length) return silence;
      const frame = Buffer.alloc(PCM_FRAME_BYTES);
      const remain = [];
      for (const sound of this._activeSounds) {
        const availBytes = sound.buf.length - sound.offset;
        const availSamples = Math.floor(availBytes / 4);
        if (availSamples <= 0) continue;
        const count = Math.min(PCM_FRAME_SAMPLES, availSamples);
        const vol = sound.volume;
        for (let i = 0; i < count; i++) {
          const src = sound.offset + i * 4;
          const dst = i * 4;
          let l = frame.readInt16LE(dst) + Math.round(sound.buf.readInt16LE(src) * vol);
          let r = frame.readInt16LE(dst + 2) + Math.round(sound.buf.readInt16LE(src + 2) * vol);
          if (l > 32767) l = 32767; else if (l < -32768) l = -32768;
          if (r > 32767) r = 32767; else if (r < -32768) r = -32768;
          frame.writeInt16LE(l, dst);
          frame.writeInt16LE(r, dst + 2);
        }
        sound.offset += count * 4;
        if (sound.offset < sound.buf.length) remain.push(sound);
      }
      this._activeSounds = remain;
      return frame;
    };

    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try { stdin.removeListener('drain', onDrain); } catch { /* ignore */ }
      // Le listener 'error' reste attaché : un EPIPE tardif après la fin du
      // processus ne doit jamais devenir une exception non gérée.
      try { stdin.end(); } catch { /* ignore */ }
    };

    const onDrain = () => {
      waitingDrain = false;
      nextFrameAt = 0;
      if (!stopped) writeDue();
    };

    // Alimentation temps réel : le tuyau PCM est consommé par FFmpeg au rythme
    // de -re, donc on n'écrit qu'une trame de 20 ms par tranche de 20 ms.
    // Sans ce cadencement, FFmpeg lirait des secondes de silence d'avance et
    // les sons du soundboard arriveraient avec un retard important.
    const writeDue = () => {
      if (stopped || waitingDrain) return;
      if (this.child !== child) { stop(); return; }
      if (!stdin || stdin.destroyed || !stdin.writable) { stop(); return; }
      const now = Date.now();
      if (!nextFrameAt) nextFrameAt = now;
      let due = Math.floor((now - nextFrameAt) / PCM_FRAME_MS) + 1;
      if (due < 1) return;
      if (due > 25) { nextFrameAt = now; due = 1; }
      nextFrameAt += due * PCM_FRAME_MS;
      try {
        for (let i = 0; i < due; i++) {
          const frame = renderFrame();
          const ok = stdin.write(frame);
          if (!ok) {
            waitingDrain = true;
            nextFrameAt = 0;
            break;
          }
        }
      } catch {
        stop();
      }
    };

    const schedule = () => {
      if (stopped) return;
      const delay = 10;
      timer = setTimeout(() => {
        timer = null;
        if (stopped) return;
        writeDue();
        schedule();
      }, delay);
      if (timer.unref) timer.unref();
    };

    const onError = () => { stop(); };
    stdin.on('error', onError);
    stdin.on('drain', onDrain);
    this._stopFeeder = stop;
    writeDue();
    schedule();
  }

  _handleChildExit(child, attemptSeq, code, signal, spawnError) {
    if (this._handledExitSeq === attemptSeq) return;
    if (this.child !== child || attemptSeq !== this._attemptSeq) return;
    this._handledExitSeq = attemptSeq;
    const plan = this.plan;
    const sessionId = this.sessionId;
    const wasStop = this._stopRequested;
    const wasStatus = this.status;
    this._lastExitInfo = { code, signal, at: Date.now() };

    // Nettoie le flux PCM et les fichiers temporaires de la tentative.
    try { this._stopFeeder && this._stopFeeder(); } catch { /* ignore */ }
    this._stopFeeder = null;
    this._activeSounds = [];
    for (const f of (this._lastAttemptTempFiles || [])) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
      this._tempFiles.delete(f);
    }
    this._lastAttemptTempFiles = [];

    // Toute sortie de ce processus rend le LIVE non confirmé.
    this.child = null;
    this.pid = null;
    this.confirmedAt = null;
    this.liveSince = null;
    this.reconnectAt = null;

    if (!plan || !sessionId) {
      this.onChange();
      return;
    }

    if (wasStop === 'restart' && this._manualRestart) {
      // Redémarrage manuel demandé : on relance un nouveau processus FFmpeg
      // dans la même session, uniquement après la fin complète du précédent.
      this._manualRestart = false;
      this._stopRequested = null;
      const applied = this._applyPendingPlan();
      this.restarts += 1;
      this.consecutiveFailures = 0;
      this.lastError = '';
      this.status = 'starting';
      this.onSessionPatch(sessionId, {
        status: 'starting',
        restarts: this.restarts,
        lastError: '',
        ...(applied || {}),
      });
      this.onLog('info', 'Redémarrage manuel de la diffusion…');
      this.onChange();
      this._spawnAttempt();
      return;
    }

    if (wasStop === 'user' || wasStop === 'shutdown') {
      const reason = wasStop === 'shutdown' ? 'server_shutdown' : 'user';
      const summary = this._lastStderrSummary();
      const err = summary && code && code !== 0 ? summary : '';
      this._finalizeSession(sessionId, {
        status: 'ended',
        endedAt: Date.now(),
        durationSec: this._elapsedSec(),
        stopReason: reason,
        lastError: err || '',
      });
      this.onLog('info', 'LIVE arrêté.');
      this.status = 'idle';
      this.lastError = '';
      this._stopRequested = null;
      this._clearPlan();
      this.onChange();
      return;
    }

    const errSummary = this._lastStderrSummary();
    const exitText = spawnError
      || (code != null ? `FFmpeg s'est arrêté (code ${code}${signal ? ', signal ' + signal : ''})` : `FFmpeg s'est arrêté${signal ? ' (signal ' + signal + ')' : ''}`);
    const message = this._redact(errSummary ? `${exitText} : ${errSummary}` : exitText);

    // Fin normale d'une source finie (vidéo unique ou playlist sans boucle).
    const naturalEnd = !spawnError && code === 0 && plan.finiteSource && ['starting', 'live'].includes(wasStatus);
    if (naturalEnd) {
      this._finalizeSession(sessionId, {
        status: 'ended',
        endedAt: Date.now(),
        durationSec: this._elapsedSec(),
        stopReason: 'finished',
        lastError: '',
      });
      this.onLog('info', 'Diffusion terminée : la source est arrivée à son terme.');
      this.status = 'idle';
      this.lastError = '';
      this._stopRequested = null;
      this._clearPlan();
      this.onChange();
      return;
    }

    this._onAttemptFailure(sessionId, message);
  }

  _onAttemptFailure(sessionId, message) {
    const plan = this.plan;
    if (!plan || !sessionId) {
      this.status = 'error';
      this.lastError = message;
      this.onChange();
      return;
    }
    const wasStarting = this.status === 'starting';
    this.consecutiveFailures += 1;
    const maxRestarts = this.maxConsecutiveRestarts;
    const autoRestart = plan.settings.autoRestart !== false;
    const errMsg = this._redact(message);

    if (!autoRestart || this.consecutiveFailures > maxRestarts) {
      this.status = 'error';
      this.lastError = errMsg;
      this._finalizeSession(sessionId, {
        status: 'error',
        endedAt: Date.now(),
        durationSec: this._elapsedSec(),
        restarts: this.restarts,
        lastError: errMsg,
        stopReason: autoRestart ? 'max_restarts' : 'error',
      });
      this.onLog('error', `LIVE en erreur : ${errMsg}`);
      this._clearPlan();
      this.onChange();
      return;
    }

    this.restarts += 1;
    const delay = Math.min(2000 * Math.pow(2, Math.max(0, this.consecutiveFailures - 1)), 30000);
    this.status = 'reconnecting';
    this.lastError = errMsg;
    this.reconnectAt = Date.now() + delay;
    this.onSessionPatch(sessionId, {
      status: 'reconnecting',
      restarts: this.restarts,
      lastError: errMsg,
    });
    this.onLog('warn', `Diffusion interrompue : ${errMsg}. Nouvelle tentative dans ${Math.round(delay / 1000)} s (${this.consecutiveFailures}/${maxRestarts}).`);
    this.onChange();
    if (this._destroyed || this._stopRequested) return;
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this._destroyed || !this.plan || this.child || this._stopRequested) return;
      this._spawnAttempt();
    }, delay);
    if (this._restartTimer.unref) this._restartTimer.unref();
    void wasStarting;
  }

  _finalizeSession(sessionId, patch) {
    this.onSessionPatch(sessionId, patch);
  }

  _clearPlan() {
    this.plan = null;
    this.sessionId = null;
    this.currentMeta = null;
    this.startedAt = null;
    this.attemptStartedAt = null;
    this._manualRestart = false;
    this._stopRequested = null;
    this._pendingPlan = null;
    for (const f of this._tempFiles) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
    }
    this._tempFiles.clear();
  }

  _elapsedSec() {
    if (!this.startedAt) return 0;
    return Math.max(0, Math.round((Date.now() - this.startedAt) / 100) / 10);
  }

  _clearRestartTimer() {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
  }

  _terminateChild(child, graceMs) {
    return new Promise((resolve) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        resolve();
      };
      child.once('exit', done);
      try { child.kill('SIGTERM'); } catch { done(); return; }
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, Math.max(500, graceMs));
      const giveUpTimer = setTimeout(done, Math.max(1000, graceMs) + 2500);
    });
  }

  _onWatchdog() {
    if (this._destroyed) return;
    const now = Date.now();
    const child = this.child;
    if (!child || !this.plan) return;
    if (this.status === 'starting' && now - this.attemptStartedAt > this.startTimeoutMs) {
      this._pushStderrLine(`Délai de démarrage dépassé (${Math.round(this.startTimeoutMs / 1000)} s sans confirmation RTMP).`);
      this.onLog('warn', 'Aucune confirmation de diffusion RTMP : relance de FFmpeg.');
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      return;
    }
    if (this.status === 'live' && this._lastProgressAt && now - this._lastProgressAt > this.stallTimeoutMs) {
      this._pushStderrLine('Flux FFmpeg figé : plus de progression depuis ' + Math.round((now - this._lastProgressAt) / 1000) + ' s.');
      this.onLog('warn', 'Flux FFmpeg figé : redémarrage automatique du processus.');
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
  }
}

module.exports = { CloudEngine, buildDestination, makeRedactor, PCM_SAMPLE_RATE, PCM_CHANNELS };
