'use strict';

// Échelle de pixelisation partagée par le moteur et les clients.
// La taille de bloc est exprimée sur la base d'un canvas 720×720 :
//   - 1 px  = logo net (0 % de floutage)
//   - 180 px = grille 4×4 (100 % de floutage, très très pixelisé)
const PIXEL_BASE_SIZE = 720;
const MAX_START_BLOCK = 180;

function clampBlur(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 50;
  return Math.min(100, Math.max(0, n));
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
  clampBlur,
  blockFromBlur,
  gridFromBlur,
  blurFromLegacyPixel,
};
