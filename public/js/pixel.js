/* Rendu pixelisé partagé entre l'overlay et le studio.
   Le canvas peut avoir une résolution élevée (ex. 2048×2048 pour l'overlay) :
   la taille de bloc reste exprimée sur la base visuelle 720 px afin que la
   pixelisation soit identique quel que soit le nombre de pixels du canvas. */
(function () {
  'use strict';

  const BASE_SIZE = 720;
  // Doit rester identique à REVEAL_CURVE dans lib/pixel.js : dé-pixelisation
  // rapide au début, ralentie sur la fin pour laisser le chat répondre.
  const REVEAL_CURVE = 2.2;

  function blockAtProgress(startBlock, progress) {
    const start = Math.max(1, Number(startBlock) || 1);
    const p = Math.min(1, Math.max(0, Number(progress) || 0));
    if (p <= 0) return start;
    if (p >= 1) return 1;
    return Math.max(1, 1 + Math.round((start - 1) * Math.pow(1 - p, REVEAL_CURVE)));
  }

  class PixelRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.size = canvas.width || BASE_SIZE;
      this.img = null;
      this.block = 1;
      this.low = document.createElement('canvas');
      this.lowCtx = this.low.getContext('2d');
    }

    /** Charge et décode l'image sans toucher au rendu courant. */
    fetchImage(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.decoding = 'async';
        img.onload = () => {
          const done = () => resolve(img);
          // Attend le décodage complet pour un rendu net dès la première image.
          if (typeof img.decode === 'function') img.decode().then(done).catch(done);
          else done();
        };
        img.onerror = () => reject(new Error('Image introuvable'));
        img.src = url;
      });
    }

    /** Applique une image déjà chargée (le client vérifie qu'elle est toujours à jour). */
    setImage(img, block) {
      this.img = img || null;
      if (block) this.block = Math.max(1, Number(block) || 1);
      this.draw(this.block);
    }

    load(url) {
      return this.fetchImage(url).then(img => {
        this.img = img;
        this.draw(this.block);
        return img;
      });
    }

    clear() {
      this.img = null;
      this.size = this.canvas.width || BASE_SIZE;
      this.ctx.clearRect(0, 0, this.size, this.size);
    }

    draw(block) {
      if (block) this.block = Math.max(1, Number(block) || 1);
      const ctx = this.ctx;
      const S = this.canvas.width || this.size;
      this.size = S;
      ctx.clearRect(0, 0, S, S);
      const img = this.img;
      if (!img) return;

      const pad = S * 0.085;
      const avail = S - pad * 2;
      const iw = img.naturalWidth || img.width || 512;
      const ih = img.naturalHeight || img.height || 512;
      const scale = Math.min(avail / iw, avail / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = (S - dw) / 2;
      const dy = (S - dh) / 2;

      const b = Math.max(1, Number(this.block) || 1);
      if (b <= 1) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, dx, dy, dw, dh);
        return;
      }

      // Grille calculée sur la base 720 px (1 px → net ; 180 px → grille 4×4).
      const grid = Math.max(2, Math.round(BASE_SIZE / b));
      if (this.low.width !== grid || this.low.height !== grid) {
        this.low.width = grid;
        this.low.height = grid;
      }
      const lctx = this.lowCtx;
      lctx.clearRect(0, 0, grid, grid);
      lctx.imageSmoothingEnabled = true;
      lctx.imageSmoothingQuality = 'medium';
      const k = grid / S;
      lctx.drawImage(img, dx * k, dy * k, dw * k, dh * k);

      ctx.imageSmoothingEnabled = false;
      ctx.imageSmoothingQuality = 'low';
      ctx.drawImage(this.low, 0, 0, grid, grid, 0, 0, S, S);
    }
  }

  PixelRenderer.BASE_SIZE = BASE_SIZE;
  PixelRenderer.REVEAL_CURVE = REVEAL_CURVE;
  PixelRenderer.blockAtProgress = blockAtProgress;
  window.PixelRenderer = PixelRenderer;
})();
