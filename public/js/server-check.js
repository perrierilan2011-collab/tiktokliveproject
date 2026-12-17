/* Vérifie que la page tourne bien derrière un serveur fonctionnel :
   - en local : serveur Node lancé (npm start) → /api/health répond { ok: true, mode: 'local' } ;
   - sur Vercel : Redis configuré + joignable, et daemon « engine » en ligne.
   Si quelque chose manque (page ouverte en file://, serveur arrêté, Redis absent,
   daemon hors ligne…), affiche une bannière d'aide en français et empêche les liens
   internes de tomber sur une page « n'existe pas ». */
(function () {
  'use strict';

  const isFile = location.protocol === 'file:';
  const LOCAL_BASE = 'http://localhost:3000';
  const GUARDED = new Set(['/', '/control', '/control/', '/overlay', '/overlay/']);
  const state = { info: null, diag: null, banner: null, inner: null, guarding: false };

  function check() {
    if (isFile) {
      return Promise.resolve({ ok: false, reason: 'file', data: null });
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok, reason, data) => {
        if (done) return;
        done = true;
        resolve({ ok, reason: reason || '', data: data || null });
      };
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = setTimeout(() => {
          try { if (ctrl) ctrl.abort(); } catch { /* ignore */ }
          finish(false, 'timeout');
        }, 5000);
        fetch('/api/health', { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
          .then(res => {
            clearTimeout(timer);
            if (!res.ok) return finish(false, 'http-' + res.status);
            res.json().then(
              data => {
                if (data && data.ok === true) finish(true, '', data);
                else finish(false, 'bad-json', data);
              },
              () => finish(false, 'bad-json')
            );
          })
          .catch(() => { clearTimeout(timer); finish(false, 'network'); });
      } catch {
        finish(false, 'error');
      }
    });
  }

  /** Analyse la réponse de /api/health et détermine l'état réel du service. */
  function diagnose(info) {
    if (isFile) return { healthy: false, mode: 'file' };
    if (!info || !info.ok) return { healthy: false, mode: 'no-server', reason: (info && info.reason) || '' };
    const d = info.data || {};
    if (d.mode !== 'vercel') return { healthy: true, mode: 'local', data: d };
    if (!d.redis || !d.redis.configured) return { healthy: false, mode: 'redis-missing', data: d };
    if (!d.redis.ok) return { healthy: false, mode: 'redis-down', data: d };
    if (!d.engine || !d.engine.online) return { healthy: false, mode: 'engine-offline', data: d };
    return { healthy: true, mode: 'vercel', data: d };
  }

  function bannerHtml(diag) {
    const codeStyle = 'background:rgba(0,0,0,.45);padding:2px 7px;border-radius:6px;color:#9df3ff;font-weight:700;font-family:Consolas,monospace;font-size:13px;';
    const titleStyle = 'font-weight:900;font-size:16px;color:#ffd27a;margin-bottom:3px;';
    const btnPrimary = 'display:inline-flex;align-items:center;gap:6px;padding:9px 16px;border-radius:11px;background:linear-gradient(135deg,#ff3d9a,#a855f7);color:#fff;font-weight:800;text-decoration:none;white-space:nowrap;border:0;cursor:pointer;font-size:14px;font-family:inherit;';
    const btnGhost = 'display:inline-flex;align-items:center;gap:6px;padding:9px 16px;border-radius:11px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.3);color:#fff;font-weight:800;text-decoration:none;white-space:nowrap;cursor:pointer;font-size:14px;font-family:inherit;';
    const base = (typeof location !== 'undefined' && !isFile) ? location.origin : LOCAL_BASE;

    if (diag.mode === 'file') {
      return {
        icon: '⚠️',
        html:
          '<div>' +
          '<div style="' + titleStyle + '">Cette page a été ouverte sans serveur</div>' +
          '<div>Le jeu n\'est pas un site statique : il faut le serveur Node. ' +
          'Dans un terminal, place-toi dans le dossier du projet et lance ' +
          '<code style="' + codeStyle + '">npm start</code>, puis ouvre ' +
          '<a data-no-guard href="' + LOCAL_BASE + '/" style="color:#9df3ff;text-decoration:underline;font-weight:700">' + LOCAL_BASE + '</a>' +
          ' — n\'ouvre pas le fichier <code style="' + codeStyle + '">index.html</code> directement.</div>' +
          '</div>',
        buttons:
          '<a data-no-guard href="' + LOCAL_BASE + '/control" style="' + btnPrimary + '">🎛️ Ouvrir le studio</a>' +
          '<a data-no-guard href="' + LOCAL_BASE + '/overlay" style="' + btnGhost + '">📺 Ouvrir l\'overlay</a>',
      };
    }

    if (diag.mode === 'no-server') {
      const isTimeout = diag.reason === 'timeout';
      return {
        icon: '📡',
        html:
          '<div>' +
          '<div style="' + titleStyle + '">' + (isTimeout ? 'Le serveur du jeu met trop de temps à répondre' : 'Impossible de joindre le serveur du jeu') + '</div>' +
          '<div>Vérifie ta connexion internet puis clique sur <b>Réessayer</b>. ' +
          'Si tu testes en local, assure-toi que <code style="' + codeStyle + '">npm start</code> tourne dans le dossier du projet. ' +
          'Sur Vercel, ouvre bien l\'URL de <b>production</b> du déploiement.</div>' +
          '</div>',
        buttons:
          '<button type="button" data-retry style="' + btnPrimary + '">🔄 Réessayer</button>' +
          '<a data-no-guard href="' + base + '/control" style="' + btnGhost + '">🎛️ Studio</a>',
      };
    }

    if (diag.mode === 'redis-missing') {
      return {
        icon: '🗄️',
        html:
          '<div>' +
          '<div style="' + titleStyle + '">Stockage Redis manquant sur ce déploiement Vercel</div>' +
          '<div>Sur Vercel, l\'état du jeu est partagé via <b>Upstash for Redis</b>. Dans le tableau de bord Vercel : ' +
          'onglet <b>Storage</b> (ou Marketplace) → ajoute <b>Upstash for Redis</b> (offre gratuite) au projet, ' +
          'vérifie que les variables <code style="' + codeStyle + '">REDIS_URL</code> / <code style="' + codeStyle + '">KV_URL</code> (ou leur variante préfixée par le nom de connexion, ex. <code style="' + codeStyle + '">STORAGE_REDIS_URL</code>) ' +
          'sont bien disponibles en <b>Production</b>, puis <b>redéploie en production</b>.</div>' +
          '</div>',
        buttons:
          '<button type="button" data-retry style="' + btnPrimary + '">🔄 Réessayer</button>' +
          '<a data-no-guard href="' + base + '/control" style="' + btnGhost + '">🎛️ Studio</a>',
      };
    }

    if (diag.mode === 'redis-down') {
      const err = diag.data && diag.data.redis && diag.data.redis.error ? ' Détail : ' + diag.data.redis.error : '';
      return {
        icon: '🔌',
        html:
          '<div>' +
          '<div style="' + titleStyle + '">Connexion à Redis impossible</div>' +
          '<div>L\'intégration Redis est présente mais la base ne répond pas. Vérifie qu\'elle n\'est pas suspendue ' +
          '(quota gratuit atteint) et que les variables <code style="' + codeStyle + '">REDIS_URL</code> / <code style="' + codeStyle + '">KV_URL</code> (ou leur variante préfixée, ex. <code style="' + codeStyle + '">STORAGE_REDIS_URL</code>) ' +
          'sont valides, puis redéploie en production.' + err.replace(/</g, '&lt;') + '</div>' +
          '</div>',
        buttons:
          '<button type="button" data-retry style="' + btnPrimary + '">🔄 Réessayer</button>' +
          '<a data-no-guard href="' + base + '/control" style="' + btnGhost + '">🎛️ Studio</a>',
      };
    }

    if (diag.mode === 'engine-offline') {
      return {
        icon: '⚙️',
        html:
          '<div>' +
          '<div style="' + titleStyle + '">Le moteur du jeu (daemon) n\'est pas en ligne</div>' +
          '<div>Sur Vercel, le moteur et la connexion TikTok tournent dans un <b>daemon « engine »</b> séparé, ' +
          'actif uniquement sur les <b>déploiements de production</b> et quand Redis fonctionne. ' +
          'Vérifie que tu ouvres bien l\'URL de production (pas une preview), que le déploiement est terminé, ' +
          'puis consulte les logs du daemon dans Vercel (onglet <b>Logs</b>). ' +
          'Sur le plan Hobby, les daemons s\'arrêtent si le quota mensuel est atteint.</div>' +
          '</div>',
        buttons:
          '<button type="button" data-retry style="' + btnPrimary + '">🔄 Réessayer</button>' +
          '<a data-no-guard href="' + base + '/control" style="' + btnGhost + '">🎛️ Studio</a>',
      };
    }

    return {
      icon: '⚠️',
      html:
        '<div>' +
        '<div style="' + titleStyle + '">Serveur Vercel incomplet</div>' +
        '<div>La fonction répond mais l\'état du service est inconnu. Consulte les logs du projet dans Vercel, puis redéploie en production.</div>' +
        '</div>',
      buttons:
        '<button type="button" data-retry style="' + btnPrimary + '">🔄 Réessayer</button>' +
        '<a data-no-guard href="' + base + '/control" style="' + btnGhost + '">🎛️ Studio</a>',
    };
  }

  function ensureBanner() {
    if (!document.body) return null;
    if (state.banner) return state.banner;
    const el = document.createElement('div');
    el.id = 'serverCheckBanner';
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:14px 18px;' +
      'background:linear-gradient(135deg,#2a1606,#3a0f1f);color:#fff5e0;border-bottom:2px solid #ffb02e;' +
      'box-shadow:0 12px 40px rgba(0,0,0,.55);font-family:"Outfit","Segoe UI",Arial,sans-serif;' +
      'font-size:14px;line-height:1.5;text-align:left;';
    const inner = document.createElement('div');
    inner.style.cssText = 'max-width:1100px;margin:0 auto;display:flex;align-items:center;gap:14px;flex-wrap:wrap;';
    el.appendChild(inner);
    document.body.appendChild(el);
    state.banner = el;
    state.inner = inner;
    return el;
  }

  function paintBanner(diag) {
    const inner = state.inner;
    if (!inner) return;
    const view = bannerHtml(diag);
    inner.innerHTML = '';
    const ico = document.createElement('div');
    ico.style.cssText = 'font-size:28px;line-height:1;flex:none;';
    ico.textContent = view.icon;
    const txt = document.createElement('div');
    txt.style.cssText = 'flex:1 1 420px;min-width:240px;';
    txt.innerHTML = view.html;
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;';
    btns.innerHTML = view.buttons;
    inner.appendChild(ico);
    inner.appendChild(txt);
    inner.appendChild(btns);
    const retry = inner.querySelector('[data-retry]');
    if (retry) {
      retry.addEventListener('click', () => {
        retry.disabled = true;
        retry.textContent = 'Vérification…';
        verify(true);
      });
    }
  }

  function showBanner(info) {
    const diag = info && info.diag ? info.diag : diagnose(info || state.info);
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => showBanner(info), { once: true });
      return;
    }
    const el = ensureBanner();
    if (!el) return;
    state.diag = diag;
    paintBanner(diag);
    el.style.display = '';
  }

  function hideBanner() {
    if (state.banner) state.banner.style.display = 'none';
  }

  /** Vérifie la santé du service et affiche/masque la bannière en conséquence. */
  function verify(force) {
    return check(force).then(info => {
      const diag = diagnose(info);
      state.info = info;
      state.diag = diag;
      if (diag.healthy) hideBanner();
      else showBanner({ ...info, diag });
      return { ...info, diag };
    }).catch(() => {
      const info = { ok: false, reason: 'error', data: null };
      const diag = diagnose(info);
      state.info = info;
      state.diag = diag;
      showBanner({ ...info, diag });
      return { ...info, diag };
    });
  }

  function isHealthy(info) {
    return diagnose(info || state.info).healthy;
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
        if (isHealthy(info)) {
          if (opensNewTab) window.open(url.href, '_blank', 'noopener');
          else location.href = url.href;
          return;
        }
        state.info = info;
        showBanner({ ...info, diag: diagnose(info) });
        try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
      });
    }, true);
  }

  function currentBase() {
    return isFile ? LOCAL_BASE : location.origin;
  }

  /**
   * Appelé quand un état de jeu valide arrive par WebSocket. Si une bannière
   * est affichée, on relance une vérification complète avant de la masquer :
   * un ancien état stocké dans Redis peut arriver alors que le daemon est hors
   * ligne, et il ne doit pas faire disparaître la bannière « daemon hors ligne ».
   */
  function noteState() {
    if (state.banner && state.banner.style.display !== 'none') verify();
  }

  window.ServerCheck = {
    isFile,
    localBase: LOCAL_BASE,
    check,
    verify,
    diagnose,
    isHealthy,
    showBanner,
    hideBanner,
    noteState,
    guardLinks,
    currentBase,
    isAvailable: () => state.info && state.info.ok === true,
  };
})();
