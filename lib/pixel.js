'use strict';

// Échelle de pixelisation partagée par le moteur et les clients.
// La taille de bloc est exprimée sur la base d'un canvas 720×720 :
//   - 1 px  = logo net (0 % de floutage)
//   - 180 px = grille 4×4 (100 % de floutage, très très pixelisé)
const PIXEL_BASE_SIZE = 720;
const MAX_START_BLOCK = 180;
// Courbe de dé-pixelisation : le logo devient identifiable vite au début pour
// laisser le temps aux spectateurs d'écrire leur réponse, puis les dernières
// étapes (blocs 1 à 5 px) durent plus longtemps afin que le chat ait le temps
// d'être lu et que les bonnes réponses soient bien détectées avant la fin.
const REVEAL_CURVE = 2.2;

function clampBlur(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 50;
  return Math.min(100, Math.max(0, n));
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * Taille de bloc (base 720 px) pour une progression 0→1.
 * `1 + (start - 1) × (1 - p)^REVEAL_CURVE` : décroissance rapide au début,
 * de plus en plus lente à l'approche de 1.
 */
function blockAtProgress(startBlock, progress) {
  const start = Math.max(1, Number(startBlock) || 1);
  const p = clamp01(progress);
  if (p <= 0) return start;
  if (p >= 1) return 1;
  return Math.max(1, 1 + Math.round((start - 1) * Math.pow(1 - p, REVEAL_CURVE)));
}

/** Convertit un pourcentage de floutage (0–100) en taille de bloc de départ. */
function blockFromBlur(blur) {
  const pct = clampBlur(blur);
  return Math.max(1, 1 + Math.round((MAX_START_BLOCK - 1) * (pct / 100)));
}

/** Grille approximative (ex. 8 pour 8×8) pour un pourcentage de floutage. */
function gridFromBlur(blur) {
  const block = blockFromBlur(blur);
  return Math.max(2, Math.round(PIXEL_BASE_SIZE / block));
}

/** Migration de l'ancien réglage startPixel (8–90 px sur canvas 720). */
function blurFromLegacyPixel(pixel) {
  const px = Number(pixel);
  if (!Number.isFinite(px)) return 50;
  const block = Math.min(MAX_START_BLOCK, Math.max(1, px));
  return Math.round(((block - 1) / (MAX_START_BLOCK - 1)) * 100);
}

module.exports = {
  PIXEL_BASE_SIZE,
  MAX_START_BLOCK,
  REVEAL_CURVE,
  clampBlur,
  clamp01,
  blockAtProgress,
  blockFromBlur,
  gridFromBlur,
  blurFromLegacyPixel,
};
