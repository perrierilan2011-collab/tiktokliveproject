'use strict';

const { spawn } = require('child_process');

function probeMedia(ffprobePath, filePath, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!ffprobePath) return reject(new Error('ffprobe est introuvable sur le serveur.'));
    const args = [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ];
    let child;
    try {
      child = spawn(ffprobePath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      return reject(err);
    }
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => {
      if (out.length < 2 * 1024 * 1024) out += c;
    });
    child.stderr.on('data', (c) => {
      if (err.length < 4000) err += c;
    });
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(new Error('Impossible de lancer ffprobe : ' + ((e && e.message) || 'erreur inconnue')));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('Analyse du fichier trop longue (délai dépassé).'));
      if (code !== 0) {
        const detail = err.trim().split(/\r?\n/).slice(-2).join(' | ');
        return reject(new Error(detail || `Fichier illisible (ffprobe code ${code}).`));
      }
      let data;
      try { data = JSON.parse(out); } catch { return reject(new Error('Réponse ffprobe illisible.')); }
      const streams = Array.isArray(data.streams) ? data.streams : [];
      const v = streams.find(s => s && s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
      const a = streams.find(s => s && s.codec_type === 'audio');
      const fmt = data.format || {};
      let duration = Number(fmt.duration);
      if (!Number.isFinite(duration) || duration <= 0) {
        duration = Number(v && v.duration);
      }
      if (!Number.isFinite(duration) || duration <= 0) duration = 0;
      let fps = 0;
      if (v && v.avg_frame_rate) {
        const [n, d] = String(v.avg_frame_rate).split('/').map(Number);
        if (Number.isFinite(n) && Number.isFinite(d) && d > 0) fps = n / d;
      }
      if ((!fps || !Number.isFinite(fps)) && v && v.r_frame_rate) {
        const [n, d] = String(v.r_frame_rate).split('/').map(Number);
        if (Number.isFinite(n) && Number.isFinite(d) && d > 0) fps = n / d;
      }
      resolve({
        duration,
        width: Number(v && v.width) || 0,
        height: Number(v && v.height) || 0,
        fps: Number.isFinite(fps) ? Math.round(fps * 100) / 100 : 0,
        hasVideo: !!v,
        hasAudio: !!a,
        videoCodec: (v && v.codec_name) || '',
        audioCodec: (a && a.codec_name) || '',
        formatName: fmt.format_name || '',
        bitRate: Number(fmt.bit_rate) || 0,
      });
    });
  });
}

module.exports = { probeMedia };
