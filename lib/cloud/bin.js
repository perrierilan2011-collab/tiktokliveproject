'use strict';

const fs = require('fs');
const { spawnSync } = require('child_process');

// Détecte un binaire exécutable et récupère sa première ligne de version.
function probeBinary(candidate, args = ['-version']) {
  if (!candidate) return null;
  if (candidate.includes('/') || candidate.includes('\\')) {
    try { if (!fs.existsSync(candidate)) return null; } catch { return null; }
  }
  try {
    const res = spawnSync(candidate, args, {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    if (res.error || res.status !== 0) return null;
    const out = String(res.stdout || res.stderr || '').split(/\r?\n/).find(l => l.trim());
    return { path: candidate, version: out || 'version inconnue' };
  } catch {
    return null;
  }
}

function resolveWithFallbacks(envPath, command, args, optionalLoader) {
  const tried = [];
  if (envPath) {
    const p = probeBinary(envPath, args);
    if (p) return p;
    tried.push(envPath);
  }
  // Binaire système (installé par apt sur le VPS Oracle / dans l'image Docker).
  const sys = probeBinary(command, args);
  if (sys) return sys;
  // Binaires statiques optionnels (pratique en développement Windows/macOS).
  if (optionalLoader) {
    try {
      const mod = optionalLoader();
      const p = probeBinary(mod, args);
      if (p) return p;
    } catch { /* module optionnel absent */ }
  }
  return { path: null, version: null, tried };
}

let cached = null;

function resolveBinaries(force = false) {
  if (cached && !force) return cached;
  const ffmpegArgs = ['-hide_banner', '-version'];
  const ffprobeArgs = ['-hide_banner', '-version'];
  const ffmpeg = resolveWithFallbacks(
    process.env.FFMPEG_PATH,
    'ffmpeg',
    ffmpegArgs,
    () => {
      try { return require('ffmpeg-static'); } catch { return null; }
    },
  );
  const ffprobe = resolveWithFallbacks(
    process.env.FFPROBE_PATH,
    'ffprobe',
    ffprobeArgs,
    () => {
      try {
        const mod = require('ffprobe-static');
        return mod && mod.path ? mod.path : null;
      } catch { return null; }
    },
  );
  cached = {
    ffmpeg: {
      path: ffmpeg.path,
      version: ffmpeg.version,
      available: !!ffmpeg.path,
    },
    ffprobe: {
      path: ffprobe.path,
      version: ffprobe.version,
      available: !!ffprobe.path,
    },
  };
  return cached;
}

module.exports = { resolveBinaries };
