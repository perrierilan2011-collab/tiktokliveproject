'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { probeMedia } = require('./probe');

const NORMALIZE_W = 1080;
const NORMALIZE_H = 1920;
const NORMALIZE_FPS = 30;

// Importe et normalise les vidéos en H.264/AAC MP4 1080×1920@30 (H.264/AAC
// homogène pour le demuxer concat et les transitions xfade). Un seul travail
// de transcodage tourne à la fois pour préserver le processeur du VPS.
class VideoProcessor {
  constructor({ db, binaries, dirs, onLog, onChange }) {
    this.db = db;
    this.binaries = binaries;
    this.dirs = dirs;
    this.onLog = onLog || (() => {});
    this.onChange = onChange || (() => {});
    this.queue = [];
    this.running = null; // { id, child, cancelled }
    this.cancelled = new Set();
    this.transcodeThreads = Math.max(1, Number(process.env.CLOUD_TRANSCODE_THREADS) || 1);
    this.transcodePreset = process.env.CLOUD_TRANSCODE_PRESET || 'veryfast';
    this._destroyed = false;
  }

  enqueue(videoId, tempPath) {
    this.cancelled.delete(videoId);
    this.queue.push({ id: videoId, tempPath });
    this._pump();
  }

  cancel(videoId) {
    this.cancelled.add(videoId);
    this.queue = this.queue.filter(j => j.id !== videoId);
    if (this.running && this.running.id === videoId) {
      this.running.cancelled = true;
      try { this.running.child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    this._cleanupFiles(videoId);
  }

  _filePaths(videoId) {
    return {
      final: path.join(this.dirs.videos, `${videoId}.mp4`),
      part: path.join(this.dirs.tmp, `${videoId}-norm.mp4`),
      thumb: path.join(this.dirs.thumbs, `${videoId}.jpg`),
    };
  }

  _cleanupFiles(videoId) {
    const p = this._filePaths(videoId);
    for (const f of [p.final, p.part, p.thumb]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
    }
  }

  _pump() {
    if (this._destroyed || this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    const run = { id: job.id, child: null, cancelled: false };
    this.running = run;
    this._process(job, run)
      .catch(err => this.onLog('error', 'Traitement vidéo : ' + ((err && err.message) || err)))
      .finally(() => {
        this.running = null;
        this.cancelled.delete(job.id);
        this._pump();
      });
  }

  async _process(job, run) {
    const { id, tempPath } = job;
    const video = this.db.getVideo(id);
    if (!video) { this._safeUnlink(tempPath); return; }
    const p = this._filePaths(id);
    const ffmpegPath = this.binaries.ffmpeg && this.binaries.ffmpeg.path;
    const ffprobePath = this.binaries.ffprobe && this.binaries.ffprobe.path;
    if (!ffmpegPath || !ffprobePath) {
      this._fail(id, tempPath, new Error('FFmpeg/ffprobe est introuvable sur le serveur.'));
      return;
    }

    try {
      const probe = await probeMedia(ffprobePath, tempPath);
      if (!probe.hasVideo) throw new Error('Le fichier ne contient pas de piste vidéo lisible.');
      if (!(probe.duration > 0)) throw new Error("Impossible de déterminer la durée de la vidéo.");
      if (run.cancelled || this.cancelled.has(id) || !this.db.getVideo(id)) return;

      try { if (fs.existsSync(p.part)) fs.unlinkSync(p.part); } catch { /* ignore */ }
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-i', tempPath];
      if (!probe.hasAudio) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
      }
      args.push('-map', '0:v:0', '-map', probe.hasAudio ? '0:a:0' : '1:a:0');
      args.push(
        '-vf', `scale=${NORMALIZE_W}:${NORMALIZE_H}:force_original_aspect_ratio=decrease,pad=${NORMALIZE_W}:${NORMALIZE_H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${NORMALIZE_FPS},format=yuv420p`,
        '-c:v', 'libx264', '-preset', this.transcodePreset, '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2',
        '-threads', String(this.transcodeThreads),
        '-movflags', '+faststart',
      );
      if (!probe.hasAudio) args.push('-shortest');
      args.push(p.part);

      await this._runNormalize(run, args, ffmpegPath, probe.duration * 1000);
      if (run.cancelled || this.cancelled.has(id) || !this.db.getVideo(id)) {
        try { if (fs.existsSync(p.part)) fs.unlinkSync(p.part); } catch { /* ignore */ }
        return;
      }
      if (!fs.existsSync(p.part) || fs.statSync(p.part).size < 1000) {
        throw new Error("La normalisation FFmpeg n'a produit aucun fichier exploitable.");
      }
      try { if (fs.existsSync(p.final)) fs.unlinkSync(p.final); } catch { /* ignore */ }
      fs.renameSync(p.part, p.final);

      // Miniature (non bloquante pour la mise en service de la vidéo).
      let thumbName = '';
      try {
        const thumbTime = Math.max(0, Math.min(1, probe.duration / 3));
        await this._runSimple(ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
          '-ss', thumbTime.toFixed(2), '-i', p.final,
          '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', p.thumb,
        ], 20000);
        if (fs.existsSync(p.thumb) && fs.statSync(p.thumb).size > 0) thumbName = path.basename(p.thumb);
      } catch { /* miniature facultative */ }

      const stat = fs.statSync(p.final);
      const existing = this.db.getVideo(id);
      if (!existing) return;
      this.db.updateVideo(id, {
        filename: path.basename(p.final),
        thumbFilename: thumbName,
        duration: Math.round(probe.duration * 100) / 100,
        size: stat.size,
        width: NORMALIZE_W,
        height: NORMALIZE_H,
        fps: NORMALIZE_FPS,
        hasAudio: true,
        status: 'ready',
        progress: 100,
        error: '',
      });
      this.onLog('info', `Vidéo prête : ${existing.name} (${Math.round(probe.duration)} s).`);
      this.onChange();
    } catch (err) {
      if (run.cancelled || this.cancelled.has(id) || !this.db.getVideo(id)) {
        try { if (fs.existsSync(p.part)) fs.unlinkSync(p.part); } catch { /* ignore */ }
      } else {
        this._fail(id, tempPath, err);
      }
    } finally {
      this._safeUnlink(tempPath);
    }
  }

  _runNormalize(run, args, ffmpegPath, durationMs) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (err) { return reject(err); }
      run.child = child;
      let outBuf = '';
      let errBuf = '';
      let lastUpdate = 0;
      let block = {};
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        outBuf += chunk;
        let idx;
        while ((idx = outBuf.indexOf('\n')) >= 0) {
          const line = outBuf.slice(0, idx).replace(/\r$/, '');
          outBuf = outBuf.slice(idx + 1);
          const eq = line.indexOf('=');
          if (eq < 0) continue;
          const k = line.slice(0, eq).trim();
          const v = line.slice(eq + 1).trim();
          block[k] = v;
          if (k !== 'progress') continue;
          const us = parseFloat(block.out_time_us || block.out_time_ms || 'NaN');
          block = {};
          const now = Date.now();
          if (Number.isFinite(us) && durationMs > 0 && now - lastUpdate >= 1000) {
            lastUpdate = now;
            const pct = Math.max(1, Math.min(99, Math.round((us / 1000 / durationMs) * 100)));
            if (!run.cancelled && this.db.getVideo(run.id)) {
              this.db.updateVideo(run.id, { progress: pct });
              this.onChange();
            }
          }
        }
      });
      child.stderr.on('data', (c) => { if (errBuf.length < 4000) errBuf += c; });
      child.once('error', (err) => reject(new Error('Impossible de lancer FFmpeg : ' + ((err && err.message) || err))));
      child.once('exit', (code, signal) => {
        if (run.cancelled) return reject(new Error('Traitement annulé.'));
        if (code !== 0) {
          const detail = errBuf.trim().split(/\r?\n/).slice(-2).join(' | ');
          return reject(new Error(detail || `FFmpeg a échoué (code ${code}${signal ? ', ' + signal : ''}).`));
        }
        resolve();
      });
    });
  }

  _runSimple(bin, args, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      } catch (err) { return reject(err); }
      let err = '';
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, timeoutMs);
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (c) => { if (err.length < 2000) err += c; });
      child.once('error', (e) => { clearTimeout(timer); reject(e); });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(); else reject(new Error(err || `Code ${code}`));
      });
    });
  }

  _fail(id, tempPath, err) {
    const msg = String((err && err.message) || err || 'Erreur de traitement vidéo').slice(0, 400);
    const existing = this.db.getVideo(id);
    if (existing) {
      this.db.updateVideo(id, { status: 'error', error: msg, progress: 0 });
      this.onLog('error', `Import vidéo échoué (${existing.name}) : ${msg}`);
    }
    this._cleanupFiles(id);
    this._safeUnlink(tempPath);
    this.onChange();
  }

  _safeUnlink(file) {
    try { if (file && fs.existsSync(file)) fs.unlinkSync(file); } catch { /* ignore */ }
  }

  shutdown() {
    this._destroyed = true;
    this.queue = [];
    if (this.running && this.running.child) {
      this.running.cancelled = true;
      try { this.running.child.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }
}

module.exports = { VideoProcessor, NORMALIZE_W, NORMALIZE_H, NORMALIZE_FPS };
