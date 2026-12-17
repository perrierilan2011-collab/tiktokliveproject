/* Landing page — démo animée + copie du lien overlay */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const isFileMode = location.protocol === 'file:';

  // ── Vérification du serveur : évite les liens morts si la page est ouverte
  //    sans « npm start » (fichier index.html en file://, Live Server, aperçu statique)
  if (window.ServerCheck) {
    window.ServerCheck.guardLinks();
    window.ServerCheck.check().then(info => {
      if (!info.ok) window.ServerCheck.showBanner();
    });
  }

  // ── Lien overlay ──────────────────────────────────────────────────────────
  const overlayUrl = (isFileMode ? 'http://localhost:3000' : location.origin) + '/overlay';
  const urlInput = $('lpOverlayUrl');
  if (urlInput) urlInput.value = overlayUrl;

  const copyBtn = $('lpCopyBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const original = copyBtn.textContent;
      try {
        await navigator.clipboard.writeText(overlayUrl);
      } catch {
        urlInput.select();
        try { document.execCommand('copy'); } catch { /* ignore */ }
      }
      copyBtn.textContent = '✅ Copié !';
      setTimeout(() => { copyBtn.textContent = original; }, 1800);
    });
  }

  // ── Démo animée dans le téléphone ─────────────────────────────────────────
  const canvas = $('lpDemoCanvas');
  if (!canvas || !window.PixelRenderer) return;

  const renderer = new window.PixelRenderer(canvas);
  const bar = $('lpDemoBar');
  const hint = $('lpDemoHint');
  const giftPop = $('lpGiftPop');

  function makeFallback() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 512, 512);
    g.addColorStop(0, '#2a0a0e');
    g.addColorStop(1, '#12060a');
    x.fillStyle = g;
    x.fillRect(0, 0, 512, 512);
    x.fillStyle = '#e50914';
    x.font = '900 360px "Arial Black", Impact, sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText('N', 256, 276);
    return c;
  }

  function setDemoProgress(p, hintText) {
    const pct = Math.round(p * 100);
    // Tailles exprimées sur la base 720 px du PixelRenderer.
    const start = 50;
    const block = Math.max(1, 1 + Math.round((start - 1) * (1 - p)));
    renderer.draw(block);
    if (bar) bar.style.width = pct + '%';
    if (hint && hint.textContent !== hintText) hint.textContent = hintText;
  }

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  async function startDemo() {
    try {
      if (isFileMode) throw new Error('file');
      await renderer.load('/api/logo-image/b-netflix');
    } catch {
      renderer.img = makeFallback();
    }

    if (reduceMotion) {
      renderer.block = 17;
      renderer.draw(17);
      if (bar) bar.style.width = '56%';
      if (hint) hint.textContent = 'Révélation 56% — 💎 les cadeaux accélèrent !';
      return;
    }

    // Chronologie : 0 → 42 % (4,2 s) · boost cadeau → 68 % (0,5 s) · → 100 % (3,9 s) · pause (2,9 s)
    const T_BOOST = 4200;
    const T_BOOST_END = 4700;
    const T_FULL = 8600;
    const CYCLE = 11500;
    let cycleStart = performance.now();
    let lastBlock = -1;
    let lastHint = '';

    function frame(now) {
      let t = now - cycleStart;
      if (t >= CYCLE) {
        cycleStart = now;
        t = 0;
        lastBlock = -1;
        lastHint = '';
      }

      let p;
      if (t < T_BOOST) {
        p = 0.42 * (t / T_BOOST);
      } else if (t < T_BOOST_END) {
        const k = (t - T_BOOST) / (T_BOOST_END - T_BOOST);
        p = 0.42 + 0.26 * (1 - Math.pow(1 - k, 2));
      } else if (t < T_FULL) {
        p = 0.68 + 0.32 * ((t - T_BOOST_END) / (T_FULL - T_BOOST_END));
      } else {
        p = 1;
      }

      const pct = Math.round(p * 100);
      const block = Math.max(1, 1 + Math.round(49 * (1 - p)));
      if (block !== lastBlock) {
        renderer.draw(block);
        lastBlock = block;
      }
      if (bar) bar.style.width = pct + '%';

      let text;
      if (t >= T_FULL) text = '🏆 Bravo @Léa ! +186 pts';
      else if (t >= T_BOOST) text = `Révélation ${pct}% — ⚡ boost cadeau +26 %`;
      else text = `Révélation ${pct}% — 💎 les cadeaux accélèrent !`;
      if (text !== lastHint) {
        hint.textContent = text;
        lastHint = text;
      }

      if (giftPop) giftPop.classList.toggle('show', t >= T_BOOST && t < T_BOOST + 2600);

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }

  startDemo();
})();
