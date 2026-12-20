'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { probeMedia } = require('./probe');

// Décode les sons importés en PCM brut stéréo 44,1 kHz 16 bits pour pouvoir
// les mixer en direct dans le flux RTMP via l'entrée PCM de FFmpeg.
class SoundProcessor {
  constructor({ db, binaries, dirs, onLog, onChange }) {
    this.db = db;
    this.binaries = binaries;
    this.dirs = dirs;
    this.onLog = onLog || (() => {});
    this.onChange = onChange || (() => {});
    this.queue = [];
    this.running = null;
    this.cancelled = new Set();
    this._destroyed = false;
  }

  enqueue(soundId, tempPath, ext) {
    this.cancelled.delete(soundId);
    this.queue.push({ id: soundId, tempPath, ext });
    this._pump();
  }

  cancel(soundId) {
    this.cancelled.add(soundId);
    this.queue = this.queue.filter(j => j.id !== soundId);
    if (this.running && this.running.id === soundId) {
      this.running.cancelled = true;
      try { this.running.child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    this._cleanupFiles(soundId);
  }

  _paths(soundId, ext = '') {
    return {
      original: path.join(this.dirs.sounds, `${soundId}${ext}`),
      pcm: path.join(this.dirs.sounds, `${soundId}.pcm`),
      pcmPart: path.join(this.dirs.tmp, `${soundId}.pcm.part`),
    };
  }

  _cleanupFiles(soundId, ext = '') {
    const p = this._paths(soundId, ext);
    for (const f of [p.pcm, p.pcmPart]) {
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
      .catch(err => this.onLog('error', 'Traitement son : ' + ((err && err.message) || err)))
      .finally(() => {
        this.running = null;
        this.cancelled.delete(job.id);
        this._pump();
      });
  }

  async _process(job, run) {
    const { id, tempPath, ext } = job;
    const sound = this.db.getSound(id);
    if (!sound) { this._safeUnlink(tempPath); return; }
    const ffmpegPath = this.binaries.ffmpeg && this.binaries.ffmpeg.path;
    const ffprobePath = this.binaries.ffprobe && this.binaries.ffprobe.path;
    const paths = this._paths(id, ext);
    let keptOriginal = '';
    try {
      if (!ffmpegPath || !ffprobePath) throw new Error('FFmpeg/ffprobe est introuvable sur le serveur.');
      if (run.cancelled || !this.db.getSound(id)) return;
      // Déplace le fichier importé dans le stockage du serveur.
      try { if (fs.existsSync(paths.original)) fs.unlinkSync(paths.original); } catch { /* ignore */ }
      fs.renameSync(tempPath, paths.original);
      keptOriginal = paths.original;
      const stat = fs.statSync(paths.original);
      const probe = await probeMedia(ffprobePath, paths.original);
      if (!probe.hasAudio) throw new Error('Le fichier ne contient aucune piste audio lisible.');
      if (run.cancelled || !this.db.getSound(id)) return;
      try { if (fs.existsSync(paths.pcmPart)) fs.unlinkSync(paths.pcmPart); } catch { /* ignore */ }
      await this._decode(run, ffmpegPath, paths.original, paths.pcmPart);
      if (run.cancelled || !this.db.getSound(id)) {
        try { if (fs.existsSync(paths.pcmPart)) fs.unlinkSync(paths.pcmPart); } catch { /* ignore */ }
        return;
      }
      if (!fs.existsSync(paths.pcmPart) || fs.statSync(paths.pcmPart).size < 4) {
        throw new Error('Décodage audio vide.');
      }
      try { if (fs.existsSync(paths.pcm)) fs.unlinkSync(paths.pcm); } catch { /* ignore */ }
      fs.renameSync(paths.pcmPart, paths.pcm);
      const pcmSize = fs.statSync(paths.pcm).size;
      const duration = probe.duration > 0 ? probe.duration : (pcmSize / 4 / 44100);
      const existing = this.db.getSound(id);
      if (!existing) return;
      this.db.updateSound(id, {
        filename: path.basename(paths.original),
        pcmFilename: path.basename(paths.pcm),
        duration: Math.round(duration * 100) / 100,
        size: stat.size,
        status: 'ready',
        progress: 100,
        error: '',
      });
      this.onLog('info', `Son prêt : ${existing.name} (${Math.round(duration * 10) / 10} s).`);
      this.onChange();
    } catch (err) {
      if (run.cancelled || this.cancelled.has(id) || !this.db.getSound(id)) {
        try { if (keptOriginal && fs.existsSync(keptOriginal)) fs.unlinkSync(keptOriginal); } catch { /* ignore */ }
        try { if (fs.existsSync(paths.pcmPart)) fs.unlinkSync(paths.pcmPart); } catch { /* ignore */ }
        this._safeUnlink(tempPath);
        return;
      }
      const msg = String((err && err.message) || err).slice(0, 400);
      this.db.updateSound(id, { status: 'error', error: msg, progress: 0 });
      this.onLog('error', `Import son échoué (${sound.name}) : ${msg}`);
      this._cleanupFiles(id, ext);
      try { if (keptOriginal && fs.existsSync(keptOriginal)) fs.unlinkSync(keptOriginal); } catch { /* ignore */ }
      this._safeUnlink(tempPath);
      this.onChange();
    } finally {
      this._safeUnlink(tempPath);
    }
  }

  _decode(run, ffmpegPath, input, output) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
          '-i', input, '-vn', '-f', 's16le', '-acodec', 'pcm_s16le', '-ac', '2', '-ar', '44100',
          output,
        ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      } catch (err) { return reject(err); }
      run.child = child;
      let errBuf = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (c) => { if (errBuf.length < 3000) errBuf += c; });
      child.once('error', (err) => reject(new Error('Impossible de lancer FFmpeg : ' + ((err && err.message) || err))));
      child.once('exit', (code) => {
        if (run.cancelled) return reject(new Error('Traitement annulé.'));
        if (code !== 0) {
          const detail = errBuf.trim().split(/\r?\n/).slice(-2).join(' | ');
          return reject(new Error(detail || `FFmpeg a échoué (code ${code}).`));
        }
        resolve();
      });
    });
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

module.exports = { SoundProcessor };
