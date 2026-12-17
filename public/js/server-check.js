/* Vérifie que la page tourne bien derrière le serveur Node (npm start).
   Si la page est ouverte sans serveur (fichier index.html en file://, Live Server,
   aperçu statique…), affiche une bannière d'aide en français et empêche les liens
   internes de tomber sur une page « n'existe pas ». */
(function () {
  'use strict';

  const isFile = location.protocol === 'file:';
  const LOCAL_BASE = 'http://localhost:3000';
  const GUARDED = new Set(['/', '/control', '/control/', '/overlay', '/overlay/']);
  const state = { available: isFile ? false : null, banner: null, guarding: false };

  function check(force) {
    if (isFile) {
      state.available = false;
      return Promise.resolve({ ok: false, reason: 'file' });
    }
    if (!force && state.available !== null) return Promise.resolve({ ok: state.available });
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok, reason) => {
        if (done) return;
        done = true;
        state.available = ok;
        resolve({ ok, reason: reason || '' });
      };
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = setTimeout(() => {
          try { if (ctrl) ctrl.abort(); } catch { /* ignore */ }
          finish(false, 'timeout');
        }, 2500);
        fetch('/api/health', { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
          .then(res => {
            clearTimeout(timer);
            if (!res.ok) return finish(false, 'http-' + res.status);
            res.json().then(
              data => finish(!!(data && data.ok === true), 'bad-json'),
              () => finish(false, 'bad-json')
            );
          })
          .catch(() => { clearTimeout(timer); finish(false, 'network'); });
      } catch {
        finish(false, 'error');
      }
    });
  }

  function showBanner() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', showBanner, { once: true });
      return;
    }
    if (state.banner) {
      state.banner.style.display = '';
      return;
    }
    const el = document.createElement('div');
    el.id = 'serverCheckBanner';
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:14px 18px;' +
      'background:linear-gradient(135deg,#2a1606,#3a0f1f);color:#fff5e0;border-bottom:2px solid #ffb02e;' +
      'box-shadow:0 12px 40px rgba(0,0,0,.55);font-family:"Outfit","Segoe UI",Arial,sans-serif;' +
      'font-size:14px;line-height:1.5;text-align:left;';

    const inner = document.createElement('div');
    inner.style.cssText = 'max-width:1100px;margin:0 auto;display:flex;align-items:center;gap:14px;flex-wrap:wrap;';

    const ico = document.createElement('div');
    ico.style.cssText = 'font-size:28px;line-height:1;flex:none;';
    ico.textContent = '⚠️';

    const txt = document.createElement('div');
    txt.style.cssText = 'flex:1 1 420px;min-width:240px;';
    const codeStyle = 'background:rgba(0,0,0,.45);padding:2px 7px;border-radius:6px;color:#9df3ff;font-weight:700;font-family:Consolas,monospace;font-size:13px;';
    txt.innerHTML =
      '<div style="font-weight:900;font-size:16px;color:#ffd27a;margin-bottom:2px">Le serveur du jeu n\'est pas lancé</div>' +
      '<div>Cette page doit être ouverte via le serveur Node (ce n\'est pas un site statique). ' +
      'Dans un terminal, place-toi dans le dossier du projet et lance ' +
      '<code style="' + codeStyle + '">npm start</code>, puis ouvre ' +
      '<a data-no-guard href="' + LOCAL_BASE + '/" style="color:#9df3ff;text-decoration:underline;font-weight:700">' + LOCAL_BASE + '</a>' +
      ' — n\'ouvre pas le fichier <code style="' + codeStyle + '">index.html</code> directement.</div>';

    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
    const studio = document.createElement('a');
    studio.href = LOCAL_BASE + '/control';
    studio.setAttribute('data-no-guard', '1');
    studio.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:9px 16px;border-radius:11px;' +
      'background:linear-gradient(135deg,#ff3d9a,#a855f7);color:#fff;font-weight:800;text-decoration:none;white-space:nowrap;';
    studio.textContent = '🎛️ Ouvrir le studio';
    const overlay = document.createElement('a');
    overlay.href = LOCAL_BASE + '/overlay';
    overlay.setAttribute('data-no-guard', '1');
    overlay.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:9px 16px;border-radius:11px;' +
      'background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.3);color:#fff;font-weight:800;text-decoration:none;white-space:nowrap;';
    overlay.textContent = '📺 Ouvrir l\'overlay';
    btns.appendChild(studio);
    btns.appendChild(overlay);

    inner.appendChild(ico);
    inner.appendChild(txt);
    inner.appendChild(btns);
    el.appendChild(inner);
    document.body.appendChild(el);
    state.banner = el;
  }

  function hideBanner() {
    if (state.banner) state.banner.style.display = 'none';
  }

  function guardLinks() {
    if (state.guarding) return;
    state.guarding = true;
    document.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || a.hasAttribute('data-no-guard') || a.hasAttribute('download')) return;
      const opensNewTab = !!(a.target && a.target !== '_self');
      let url;
      try { url = new URL(a.getAttribute('href'), location.href); } catch { return; }

      const isFileLink = isFile && url.protocol === 'file:' &&
        (/\/(control|overlay)\/?$/.test(url.pathname) || /(control|overlay)\.html$/.test(url.pathname));
      const isInternal = !isFile && url.origin === location.origin && GUARDED.has(url.pathname);
      if (!isFileLink && !isInternal) return;

      e.preventDefault();
      check(true).then(info => {
        if (info.ok) {
          if (opensNewTab) window.open(url.href, '_blank', 'noopener');
          else location.href = url.href;
          return;
        }
        showBanner();
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
      });
    }, true);
  }

  function currentBase() {
    return isFile ? LOCAL_BASE : location.origin;
  }

  window.ServerCheck = {
    isFile,
    localBase: LOCAL_BASE,
    check,
    showBanner,
    hideBanner,
    guardLinks,
    currentBase,
    isAvailable: () => state.available === true,
  };
})();
