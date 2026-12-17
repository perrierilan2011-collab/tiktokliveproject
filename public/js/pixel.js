/* Rendu pixelisé partagé entre l'overlay et le studio. */
(function () {
  'use strict';

  class PixelRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.size = canvas.width || 720;
      this.img = null;
      this.block = 1;
      this.low = document.createElement('canvas');
      this.lowCtx = this.low.getContext('2d');
    }

    load(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          this.img = img;
          this.draw(this.block);
          resolve(img);
        };
        img.onerror = () => reject(new Error('Image introuvable'));
        img.src = url;
      });
    }

    clear() {
      this.img = null;
      this.ctx.clearRect(0, 0, this.size, this.size);
    }

    draw(block) {
      if (block) this.block = Math.max(1, Number(block) || 1);
      const ctx = this.ctx;
      const S = this.size;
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

      const b = Math.max(1, Math.round(this.block));
      if (b <= 1) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, dx, dy, dw, dh);
        return;
      }

      const grid = Math.max(2, Math.round(S / b));
      if (this.low.width !== grid) {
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
      ctx.drawImage(this.low, 0, 0, grid, grid, 0, 0, S, S);
    }
  }

  window.PixelRenderer = PixelRenderer;
})();
