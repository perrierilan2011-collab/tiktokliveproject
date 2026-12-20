/* Studio de contrôle — logique client */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const nf = new Intl.NumberFormat('fr-FR');
  const fmtNum = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');

  const isFileMode = location.protocol === 'file:';
  const overlayUrl = (isFileMode && window.ServerCheck ? window.ServerCheck.localBase : location.origin) + '/overlay';
  $('overlayUrlInput').value = overlayUrl;

  // Si la page n'est pas servie par le serveur Node (fichier ouvert directement, Live Server…),
  // on affiche une bannière d'aide et on protège les liens internes.
  if (window.ServerCheck) {
    window.ServerCheck.guardLinks();
    window.ServerCheck.verify();
  }

  // ── Toasts ────────────────────────────────────────────────────────────────
  function toast(message, type) {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 280); }, 3200);
    while (box.children.length > 4) box.removeChild(box.firstElementChild);
  }

  async function copyOverlayUrl() {
    try {
      await navigator.clipboard.writeText(overlayUrl);
      toast('Lien overlay copié ! Colle-le dans TikTok LIVE Studio.', 'ok');
    } catch {
      const inp = $('overlayUrlInput');
      inp.select();
      try { document.execCommand('copy'); toast('Lien overlay copié !', 'ok'); }
      catch { toast('Copie impossible — sélectionne le lien manuellement.', 'err'); }
    }
  }
  $('copyOverlayBtn').addEventListener('click', copyOverlayUrl);
  if ($('copyOverlayBtn2')) $('copyOverlayBtn2').addEventListener('click', copyOverlayUrl);

  // ── Navigation par onglets (interface simplifiée) ─────────────────────────
  const TAB_KEY = 'dtl-studio-tab-v1';
  const tabButtons = Array.from(document.querySelectorAll('[data-tab]'));
  const tabPanels = Array.from(document.querySelectorAll('[data-panel]'));
  function activateTab(name, persist) {
    const valid = tabButtons.some(b => b.dataset.tab === name) ? name : 'live';
    tabButtons.forEach(b => {
      const on = b.dataset.tab === valid;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    tabPanels.forEach(p => p.classList.toggle('active', p.dataset.panel === valid));
    if (persist) {
      try { localStorage.setItem(TAB_KEY, valid); } catch { /* ignore */ }
      try { history.replaceState(null, '', '#' + valid); } catch { /* ignore */ }
    }
    if (valid === 'layout') {
      const card = $('layoutCard');
      if (card && window.requestAnimationFrame) requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }
  }
  tabButtons.forEach(btn => btn.addEventListener('click', () => activateTab(btn.dataset.tab, true)));
  window.addEventListener('hashchange', () => activateTab(location.hash.replace(/^#/, ''), false));
  (function initTab() {
    let saved = '';
    try { saved = localStorage.getItem(TAB_KEY) || ''; } catch { /* ignore */ }
    const fromHash = location.hash.replace(/^#/, '');
    activateTab(fromHash || saved || 'live', false);
  })();

  // ── API ───────────────────────────────────────────────────────────────────
  const API = {
    async request(method, path, body) {
      const opts = { method, headers: { 'x-dtl-role': 'control' } };
      if (body instanceof FormData) {
        // Transmet le dernier snapshot connu (synchronisation multi-instances Vercel).
        if (lastSync) { try { body.append('_sync', JSON.stringify(lastSync)); } catch { /* ignore */ } }
        opts.body = body;
      } else if (body !== undefined || lastSync) {
        const payload = body !== undefined
          ? ((body && typeof body === 'object' && !Array.isArray(body)) ? { ...body } : body)
          : {};
        if (lastSync && payload && typeof payload === 'object' && !Array.isArray(payload)) payload._sync = lastSync;
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(payload);
      }
      const res = await fetch(path, opts);
      let data = {};
      try { data = await res.json(); } catch { /* ignore */ }
      if (data && data.sync) lastSync = data.sync;
      if (data && Number(data.rev) > lastStateRev) lastStateRev = Number(data.rev);
      if (!res.ok) throw new Error(data.error || ('Erreur ' + res.status));
      return data;
    },
    post(path, body) { return this.request('POST', path, body); },
    del(path) { return this.request('DELETE', path); },
  };

  function avatarHtml(user, cls) {
    const name = String((user && (user.nickname || user.uniqueId)) || '?');
    const initial = esc(name.trim().charAt(0).toUpperCase() || '?');
    const avatar = user && user.avatar ? esc(user.avatar) : '';
    const img = avatar ? `<img src="${avatar}" referrerpolicy="no-referrer" alt="" onerror="this.remove()">` : '';
    return `<span class="avatar ${cls || ''}"><span>${initial}</span>${img}</span>`;
  }

  // ── État local ────────────────────────────────────────────────────────────
  let state = null;
  let lastSync = null;
  let lastStateRev = 0;
  let serverOffset = 0;
  let ws = null;
  // polling de secours (/api/state) : utilisé sur Vercel et si le WebSocket tombe
  let pollActive = false;
  let pollTimer = null;
  let lastStateAt = 0;
  const ctrlRenderer = new window.PixelRenderer($('ctrlCanvas'));
  let ctrlKey = null;
  let ctrlLoadSeq = 0;
  let ctrlImgReady = false;
  let boardsSig = '';
  let customSig = '';
  let soundSig = '';
  let liveBlock = 1;
  let lastMusicSettings = { url: '', volume: 0.4, enabled: true, requestDiamonds: 50, skipSeq: 0, playSeq: 0, fallbackBuiltin: true };
  let musicUrlDirty = false;
  let musicSavePending = null;
  let lastSettings = {};
  let musicPickSig = '';
  let musicPreviewOn = false;
  let musicPreviewPlayer = null;
  let musicPreviewSourceUrl = '';
  // reconnexion discrète (les WebSockets Vercel sont coupés toutes les 300 s)
  let reconnectDelay = 800;
  let reconnectTimer = null;
  let connWarnTimer = null;
  let healthTimer = null;
  let awaitingState = false;

  function isEditing(el) {
    return document.activeElement === el || el.dataset.busy === '1';
  }
  function markBusy(el) { el.dataset.busy = '1'; }
  function unmarkBusySoon(el, delay) {
    setTimeout(() => { delete el.dataset.busy; }, delay == null ? 400 : delay);
  }

  // ── Libellés réglages ─────────────────────────────────────────────────────
  function fmtSetting(key, value) {
    if (key === 'roundDuration') return Math.round(value) + ' s';
    if (key === 'nextDelay') return Math.round(value) + ' s';
    if (key === 'guessBoardSize') return Math.round(value) + (Math.round(value) > 1 ? ' devineurs' : ' devineur');
    if (key === 'startBlur') return Math.round(value) + ' %';
    if (key === 'masterVolume' || key === 'alertsVolume' || key === 'voiceVolume') return Math.round(value * 100) + ' %';
    return String(value);
  }
  function startBlurGrid(pct) {
    const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    const block = 1 + Math.round(179 * (p / 100));
    return Math.max(2, Math.round(720 / Math.max(1, block)));
  }
  function setSettingLabel(key, value) {
    const el = document.querySelector(`[data-val-for="${key}"]`);
    if (el) el.textContent = fmtSetting(key, value);
    if (key === 'startBlur') {
      const pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
      const hint = $('blurHint');
      if (hint) {
        const grid = startBlurGrid(pct);
        if (pct <= 0) hint.textContent = '0 % : le logo est net dès le départ (aucune pixelisation).';
        else if (pct >= 100) hint.textContent = '100 % : grille 4×4 — rendu extrême, très très pixelisé.';
        else if (grid >= 48) hint.textContent = `Grille très fine (~${grid}×${grid} blocs) : le logo est presque net au départ.`;
        else hint.textContent = `Grille de départ : ~${grid}×${grid} blocs. Plus le % est élevé, plus le logo est pixelisé (100 % = grille 4×4 extrême).`;
      }
      document.querySelectorAll('#blurPresets [data-blur]').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.blur) === pct);
      });
    }
  }
  function syncLabelsFromState(settings) {
    for (const key of ['roundDuration', 'nextDelay', 'guessBoardSize', 'startBlur', 'masterVolume', 'alertsVolume', 'voiceVolume']) {
      setSettingLabel(key, settings[key]);
    }
  }

  // ── Prévisualisation ──────────────────────────────────────────────────────
  async function loadCtrlLogo(cur, key) {
    const seq = ++ctrlLoadSeq;
    ctrlKey = key;
    ctrlImgReady = false;
    $('ctrlLoading').classList.add('show');
    const base = cur.imageUrl;
    try {
      const img = await ctrlRenderer.fetchImage(base + '?r=' + encodeURIComponent(key));
      if (seq !== ctrlLoadSeq) return;
      ctrlRenderer.setImage(img);
      ctrlImgReady = true;
      $('ctrlLoading').classList.remove('show');
      applyLive(true);
    } catch (err) {
      if (seq !== ctrlLoadSeq) return;
      try {
        await new Promise(r => setTimeout(r, 700));
        if (seq !== ctrlLoadSeq) return;
        const img = await ctrlRenderer.fetchImage(base + '?r=' + encodeURIComponent(key) + '&retry=1');
        if (seq !== ctrlLoadSeq) return;
        ctrlRenderer.setImage(img);
        ctrlImgReady = true;
        $('ctrlLoading').classList.remove('show');
        applyLive(true);
      } catch (err2) {
        if (seq !== ctrlLoadSeq) return;
        ctrlImgReady = false;
        $('ctrlLoading').classList.remove('show');
      }
    }
  }

  // ── Rendu panneaux ────────────────────────────────────────────────────────
  function renderBoards(st) {
    const gb = st.giftBoard || [];
    const qb = st.guessBoard || [];
    const sig = JSON.stringify([gb, qb]);
    if (sig === boardsSig) return;
    boardsSig = sig;

    $('ctrlGiftBoard').innerHTML = gb.length ? gb.map((g, i) => `
      <div class="b-row${i === 0 ? ' top1' : ''}">
        <span class="b-rank">${i === 0 ? '👑' : i + 1}</span>
        ${avatarHtml(g, 'b-avatar')}
        <span class="b-name">${esc(g.nickname || g.uniqueId)}<small>${g.gifts || 0} cadeau(x) • dernier : ${esc(g.lastGift || '—')}</small></span>
        <span class="b-val">💎 ${nf.format(g.diamonds || 0)}</span>
      </div>`).join('') : '<div class="board-empty">Aucun cadeau pour le moment.</div>';

    $('ctrlGuessBoard').innerHTML = qb.length ? qb.map((g, i) => `
      <div class="b-row${i === 0 ? ' top1' : ''}">
        <span class="b-rank">${i === 0 ? '🏆' : i + 1}</span>
        ${avatarHtml(g, 'b-avatar')}
        <span class="b-name">${esc(g.nickname || g.uniqueId)}<small>${g.wins || 0} logo(s) trouvé(s)</small></span>
        <span class="b-val green">${nf.format(g.points || 0)} pts</span>
      </div>`).join('') : '<div class="board-empty">Aucune bonne réponse pour le moment.</div>';
  }

  function renderCustomLogos(st) {
    const list = st.customLogos || [];
    const sig = JSON.stringify(list);
    if (sig === customSig) return;
    customSig = sig;
    const box = $('customLogoList');
    if (!list.length) {
      box.innerHTML = '<div class="board-empty">Aucun logo personnalisé pour le moment.</div>';
      return;
    }
    box.innerHTML = list.map(l => `
      <div class="custom-item">
        <img src="/api/logo-image/${encodeURIComponent(l.id)}" alt="" />
        <div class="ci-main">
          <div class="ci-name">${esc(l.name)}</div>
          <div class="ci-aliases">${esc((l.aliases || []).join(', ') || '—')}</div>
        </div>
        <button class="btn tiny danger" data-del-logo="${esc(l.id)}" type="button">🗑 Supprimer</button>
      </div>`).join('');
  }

  function syncSoundsUI(st) {
    if (!st.soundConfig) return;
    document.querySelectorAll('.sound-row').forEach(row => {
      const target = row.dataset.target;
      const cfg = target === 'win' ? st.soundConfig.win : st.soundConfig.tiers[Number(target.slice(4))];
      if (!cfg) return;
      const input = row.querySelector('[data-url]');
      const status = row.querySelector('[data-status]');
      if (!isEditing(input)) input.value = cfg.url || '';
      const text = cfg.file ? 'Fichier importé : ' + cfg.file : cfg.url ? 'Lien : ' + cfg.url : 'Synthé intégré';
      if (status.textContent !== text) {
        status.textContent = text;
        status.classList.toggle('custom', !!(cfg.file || cfg.url));
      }
    });
  }

  // ── Musique de fond (playlist) ────────────────────────────────────────────
  const MUSIC_HINT_DEFAULT = 'Formats acceptés : playlist YouTube / YouTube Music, playlist ou titre Deezer (titres complets via YouTube), liens audio directs, ou « builtin » pour la musique intégrée (sans lien, fonctionne hors ligne). Spotify, Apple Music, SoundCloud et Tidal ne sont pas lus directement.';

  function updateMusicHint(text) {
    const hint = $('musicUrlHint');
    if (!hint) return;
    const raw = String(text || '').trim();
    if (!raw || !window.LiveMusic) {
      hint.textContent = MUSIC_HINT_DEFAULT;
      hint.classList.remove('ok', 'warn');
      return;
    }
    const info = window.LiveMusic.describe(raw);
    hint.textContent = info.message;
    const mixed = ['builtins', 'youtubes', 'deezers', 'audios'].filter(k => info[k] && info[k].length).length > 1;
    const extra = info.invalid.length > 0 || (info.unsupported && info.unsupported.length > 0);
    hint.classList.toggle('ok', info.kind !== 'none' && !mixed && !extra);
    hint.classList.toggle('warn', extra || mixed);
  }

  function renderMusicSummary() {
    if (musicPreviewOn) return;
    const el = $('musicStatus');
    if (!el) return;
    const m = lastMusicSettings;
    const url = String(m.url || '').trim();
    let text = '';
    let cls = '';
    if (!url) {
      text = 'Aucune playlist configurée : la musique de fond est désactivée.';
    } else if (window.LiveMusic) {
      const info = window.LiveMusic.describe(url);
      if (info.kind === 'none') {
        text = 'Lien non reconnu : la musique ne sera pas lue.';
        cls = 'error';
      } else {
        const dz = info.deezers && info.deezers[0];
        const deezerLabel = !dz ? 'Deezer'
          : dz.shortUrl ? 'Lien Deezer'
            : dz.kind === 'track' ? 'Titre Deezer'
              : dz.kind === 'album' ? 'Album Deezer' : 'Playlist Deezer';
        const src = info.kind === 'builtin'
          ? 'Musique intégrée (sans lien)'
          : info.kind === 'youtube'
            ? (info.youtubes[0].listId ? 'Playlist YouTube' : 'Vidéo YouTube')
            : info.kind === 'deezer'
              ? deezerLabel + (dz && dz.kind === 'track' ? ' (lecture complète)' : ' (titres complets)')
              : (info.audios.length > 1 ? info.audios.length + ' pistes audio' : 'Lien audio direct');
        if (!m.enabled) {
          text = src + ' enregistrée • musique désactivée (coche « Activer la musique dans l\'overlay »).';
        } else {
          text = src + ' active dans l\'overlay • lecture en boucle • volume ' + Math.round(m.volume * 100) + ' %.';
          cls = 'custom';
        }
      }
    }
    el.textContent = text;
    el.classList.remove('custom', 'error');
    if (cls) el.classList.add(cls);
  }

  function renderMusicPickStatus(st) {
    const el = $('musicPickStatus');
    if (!el) return;
    const s = (st && st.settings) || {};
    const threshold = Math.max(0, Math.round(Number(s.music && s.music.requestDiamonds) || 0));
    const picks = Array.isArray(st && st.musicPicks) ? st.musicPicks.filter(p => p && Number(p.credits) > 0) : [];
    const req = st && st.activeMusicRequest;
    const parts = [];
    if (threshold > 0) {
      parts.push('🎁 Cadeau ≥ ' + nf.format(threshold) + ' 💎 : le prochain message du viewer choisit la musique.');
      if (picks.length) {
        parts.push('En attente : ' + picks.map(p => '@' + (p.nickname || p.uniqueId) + (Number(p.credits) > 1 ? ' x' + p.credits : '')).join(', '));
      }
    } else {
      parts.push('🎁 Choix de la musique par cadeau désactivé (mets un nombre de pièces > 0).');
    }
    if (req && req.title) {
      const who = (req.user && (req.user.nickname || req.user.uniqueId)) || 'viewer';
      parts.push('Dernier choix : @' + who + ' — ' + req.title + (req.author ? ' (' + req.author + ')' : ''));
    }
    const text = parts.join(' • ');
    if (text === musicPickSig) return;
    musicPickSig = text;
    el.hidden = false;
    el.textContent = text;
    el.classList.add('custom');
  }

  function syncMusicUI(settings) {
    const raw = settings && settings.music && typeof settings.music === 'object' ? settings.music : {};
    const m = {
      url: typeof raw.url === 'string' ? raw.url : '',
      volume: Number.isFinite(Number(raw.volume)) ? Math.max(0, Math.min(1, Number(raw.volume))) : 0.4,
      enabled: raw.enabled == null ? true : !!raw.enabled,
      requestDiamonds: Number.isFinite(Number(raw.requestDiamonds)) ? Math.max(0, Math.round(Number(raw.requestDiamonds))) : 50,
      skipSeq: Number.isFinite(Number(raw.skipSeq)) ? Math.max(0, Math.round(Number(raw.skipSeq))) : 0,
      playSeq: Number.isFinite(Number(raw.playSeq)) ? Math.max(0, Math.round(Number(raw.playSeq))) : 0,
      fallbackBuiltin: raw.fallbackBuiltin == null ? true : !!raw.fallbackBuiltin,
    };
    lastMusicSettings = m;
    if (musicPreviewOn && musicPreviewPlayer) {
      try {
        musicPreviewPlayer.apply({
          url: musicPreviewSourceUrl,
          volume: m.volume,
          enabled: true,
          master: typeof lastSettings.masterVolume === 'number' ? lastSettings.masterVolume : 1,
          fallbackBuiltin: m.fallbackBuiltin !== false,
        });
      } catch { /* ignore */ }
    }
    const ta = $('musicUrl');
    if (ta) {
      if (ta.value.trim() === String(m.url || '').trim()) musicUrlDirty = false;
      if (!isEditing(ta) && !musicUrlDirty) ta.value = m.url;
    }
    const range = $('musicVolume');
    if (range && !isEditing(range)) {
      range.value = String(m.volume);
      $('musicVolumeVal').textContent = Math.round(m.volume * 100) + ' %';
    }
    const reqInput = $('musicRequestDiamonds');
    if (reqInput && !isEditing(reqInput)) reqInput.value = String(m.requestDiamonds);
    const chk = $('musicEnabled');
    if (chk && !isEditing(chk)) chk.checked = m.enabled;
    const fb = $('musicFallbackBuiltin');
    if (fb && !isEditing(fb)) fb.checked = m.fallbackBuiltin;
    updateMusicHint(ta ? ta.value : m.url);
    renderMusicSummary();
  }

  function stopMusicPreview() {
    musicPreviewOn = false;
    if (musicPreviewPlayer) {
      try { musicPreviewPlayer.destroy(); } catch { /* ignore */ }
      musicPreviewPlayer = null;
    }
    const btn = $('btnMusicTest');
    if (btn) btn.textContent = '▶ Écouter un aperçu';
    const box = $('musicPreview');
    if (box) { box.innerHTML = ''; box.hidden = true; }
    renderMusicSummary();
  }

  function startMusicPreview() {
    const box = $('musicPreview');
    const statusEl = $('musicStatus');
    if (!window.LiveMusic || !box || !statusEl) { toast('Lecteur musique indisponible.', 'err'); return; }
    const url = ($('musicUrl').value || '').trim();
    const parsed = window.LiveMusic.parseSources(url);
    if (parsed.kind === 'none') {
      toast('Colle d\'abord une playlist YouTube, Deezer, un lien audio direct (.mp3) ou « builtin ».', 'err');
      return;
    }
    stopMusicPreview();
    box.innerHTML = '';
    box.hidden = false;
    musicPreviewOn = true;
    musicPreviewSourceUrl = url;
    const btn = $('btnMusicTest');
    btn.textContent = '⏹ Arrêter l\'aperçu';
    statusEl.textContent = 'Aperçu : chargement…';
    statusEl.classList.remove('custom', 'error');
    window.LiveAudio.unlock();
    const vol = Number($('musicVolume').value);
    musicPreviewPlayer = new window.LiveMusic.Player({
      container: box,
      ytWidth: 320,
      ytHeight: 180,
      onStatus: (status) => {
        if (!musicPreviewOn) return;
        statusEl.textContent = 'Aperçu : ' + status.message;
        statusEl.classList.toggle('custom', status.state === 'playing');
        statusEl.classList.toggle('error', status.state === 'error');
      },
    });
    musicPreviewPlayer.apply({
      url,
      volume: Number.isFinite(vol) ? vol : 0.4,
      enabled: true,
      master: typeof lastSettings.masterVolume === 'number' ? lastSettings.masterVolume : 1,
      fallbackBuiltin: lastMusicSettings.fallbackBuiltin !== false,
    });
  }

  async function saveMusicUrlNow(showToast) {
    const ta = $('musicUrl');
    if (!ta) return false;
    const url = ta.value.trim();
    if (window.LiveMusic && url) {
      const info = window.LiveMusic.describe(url);
      if (info.kind === 'none') { toast(info.message, 'err'); return false; }
      // Pour Deezer, on vérifie tout de suite auprès du serveur que la playlist
      // / le titre existe et contient des extraits lisibles (message clair).
      if (info.kind === 'deezer') {
        markBusy(ta);
        try {
          const res = await fetch('/api/deezer/resolve?url=' + encodeURIComponent(url), { cache: 'no-store' });
          let data = {};
          try { data = await res.json(); } catch { /* ignore */ }
          if (!res.ok || !data.ok) throw new Error(data.error || 'Playlist Deezer introuvable ou sans piste lisible.');
        } catch (e) {
          const msg = !e || !e.message || /failed to fetch|networkerror|load failed/i.test(e.message)
            ? 'Impossible de vérifier le lien Deezer (serveur injoignable).'
            : e.message;
          toast(msg, 'err');
          $('musicStatus').textContent = msg;
          $('musicStatus').classList.add('error');
          unmarkBusySoon(ta, 400);
          return false;
        }
      }
    }
    const previous = lastMusicSettings.url || '';
    markBusy(ta);
    try {
      await API.post('/api/settings', { music: { url } });
      lastMusicSettings = { ...lastMusicSettings, url };
      musicUrlDirty = false;
      if (showToast) toast(url ? 'Playlist enregistrée ! Elle est lue dans l\'overlay.' : 'Musique de fond retirée.', 'ok');
      if (musicPreviewOn && url !== previous) startMusicPreview();
      else renderMusicSummary();
      return true;
    } catch (e) {
      toast(e.message, 'err');
      return false;
    } finally {
      unmarkBusySoon(ta, 500);
    }
  }

  // Déduplique / sérialise les enregistrements concurrents (perte de focus + clic sur un bouton).
  function saveMusicUrl(showToast) {
    const prev = musicSavePending;
    const task = prev
      ? prev.catch(() => {}).then(() => saveMusicUrlNow(showToast))
      : saveMusicUrlNow(showToast);
    musicSavePending = task;
    task.finally(() => { if (musicSavePending === task) musicSavePending = null; }).catch(() => {});
    return task;
  }

  // ── Éditeur visuel de mise en page (iframe /overlay?editor=1) ─────────────
  const BLOCK_META = [
    { id: 'header', label: 'En-tête LIVE / manche', ico: '🔴' },
    { id: 'title', label: 'Titre du jeu', ico: '🔤' },
    { id: 'logo', label: 'Carte du logo', ico: '🖼️' },
    { id: 'winner', label: 'Bandeau premier trouveur', ico: '🥇' },
    { id: 'progress', label: 'Barre de progression', ico: '📊' },
    { id: 'nowPlaying', label: 'Musique en cours', ico: '🎵' },
    { id: 'giftBoard', label: 'Classement cadeaux', ico: '💎' },
    { id: 'guessBoard', label: 'Classement devineurs', ico: '⭐' },
    { id: 'chat', label: 'Chat LIVE', ico: '💬' },
  ];
  function normalizeLayout(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = {};
    for (const def of BLOCK_META) {
      const b = src[def.id] && typeof src[def.id] === 'object' ? src[def.id] : {};
      const clampN = (v, min, max, fb) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
      };
      out[def.id] = {
        x: Math.round(clampN(b.x, -1080, 1080, 0)),
        y: Math.round(clampN(b.y, -1920, 1920, 0)),
        scale: Math.round(clampN(b.scale, 0.4, 2, 1) * 100) / 100,
        visible: b.visible == null ? true : !!b.visible,
      };
    }
    return out;
  }
  // La composition (mise en page) est enregistrée côté serveur (/api/settings)
  // ET sauvegardée dans le navigateur (localStorage). Sur Vercel, où les
  // réglages en mémoire et /tmp sont éphémères, le studio (et l'overlay) la
  // restaure automatiquement dès qu'un serveur repart avec les réglages par défaut.
  const LAYOUT_STORE_KEY = 'dtl-layout-v1';
  let editorLayout = null;
  let layoutSelectedId = null;
  let layoutDirty = false;
  let layoutSaveBusy = false;
  let layoutSaveTimer = null;
  let layoutSavedSig = '';
  let layoutIgnoreUntil = 0;
  let layoutLocalSavedAt = 0;
  let layoutFirstSync = true;
  let layoutRetryTimer = null;
  let layoutErrorToastAt = 0;

  function readStoredLayout() {
    try {
      const raw = localStorage.getItem(LAYOUT_STORE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.layout) return null;
      return {
        layout: normalizeLayout(data.layout),
        savedAt: Number.isFinite(Number(data.savedAt)) ? Math.max(0, Math.round(Number(data.savedAt))) : 0,
        dirty: !!data.dirty,
      };
    } catch { return null; }
  }
  function writeStoredLayout(layout, savedAt, dirty) {
    try {
      localStorage.setItem(LAYOUT_STORE_KEY, JSON.stringify({
        layout: normalizeLayout(layout),
        savedAt: Math.max(0, Math.round(Number(savedAt) || 0)),
        dirty: !!dirty,
      }));
    } catch { /* stockage indisponible (navigation privée…) : le serveur reste la source */ }
  }
  // Affiche tout de suite la composition mémorisée dans l'éditeur (avant même
  // la réponse du serveur), pour éviter un retour visuel aux positions par défaut.
  (function initStoredLayout() {
    const stored = readStoredLayout();
    if (!stored) return;
    editorLayout = stored.layout;
    layoutLocalSavedAt = stored.savedAt;
    renderLayoutList();
  })();

  function layoutFrame() { return $('layoutFrame'); }
  function postToLayoutFrame(msg) {
    const frame = layoutFrame();
    if (!frame || !frame.contentWindow) return;
    try { frame.contentWindow.postMessage(msg, '*'); } catch { /* ignore */ }
  }
  function pushLayoutToFrame() {
    if (!editorLayout) return;
    postToLayoutFrame({ type: 'dtl-layout', layout: JSON.parse(JSON.stringify(editorLayout)) });
  }
  function scheduleLayoutSave(delay) {
    layoutDirty = true;
    if (editorLayout) writeStoredLayout(editorLayout, layoutLocalSavedAt, true);
    $('layoutSaveState').textContent = 'Enregistrement…';
    clearTimeout(layoutSaveTimer);
    layoutSaveTimer = setTimeout(saveLayout, delay == null ? 350 : delay);
  }
  async function saveLayout() {
    if (!editorLayout) return;
    if (layoutSaveBusy) { scheduleLayoutSave(250); return; }
    layoutSaveBusy = true;
    clearTimeout(layoutRetryTimer);
    layoutRetryTimer = null;
    const payload = JSON.parse(JSON.stringify(editorLayout));
    try {
      const res = await API.post('/api/settings', { layout: payload });
      const sameAsPayload = JSON.stringify(editorLayout) === JSON.stringify(payload);
      if (sameAsPayload && res && res.settings && res.settings.layout) {
        layoutDirty = false;
        editorLayout = normalizeLayout(res.settings.layout);
        layoutSavedSig = JSON.stringify(editorLayout);
        layoutLocalSavedAt = Math.max(0, Math.round(Number(res.settings.layoutUpdatedAt) || 0)) || layoutLocalSavedAt;
        layoutIgnoreUntil = Date.now() + 1000;
        writeStoredLayout(editorLayout, layoutLocalSavedAt, false);
        layoutErrorToastAt = 0;
        $('layoutSaveState').textContent = 'Enregistré ✓';
        renderLayoutList();
        pushLayoutToFrame();
      } else {
        scheduleLayoutSave(200);
      }
    } catch (err) {
      // On garde la composition localement (dirty) et on retente dès que le
      // serveur redevient joignable : rien n'est perdu côté navigateur.
      if (editorLayout) writeStoredLayout(editorLayout, layoutLocalSavedAt, true);
      $('layoutSaveState').textContent = 'Erreur — nouvel essai…';
      if (Date.now() - layoutErrorToastAt > 8000) {
        layoutErrorToastAt = Date.now();
        toast('Mise en page conservée localement — enregistrement dès que le serveur répond (' + err.message + ')', 'err');
      }
      clearTimeout(layoutRetryTimer);
      layoutRetryTimer = setTimeout(() => { if (layoutDirty) saveLayout(); }, 4000);
    } finally {
      layoutSaveBusy = false;
    }
  }
  function syncLayoutFromState(settings) {
    if (!settings || !settings.layout) return;
    const incoming = normalizeLayout(settings.layout);
    const incomingSig = JSON.stringify(incoming);
    const serverAt = Math.max(0, Math.round(Number(settings.layoutUpdatedAt) || 0));
    if (layoutFirstSync) {
      layoutFirstSync = false;
      const stored = readStoredLayout();
      if (stored) {
        const storedSig = JSON.stringify(stored.layout);
        if (storedSig === incomingSig) {
          editorLayout = incoming;
          layoutLocalSavedAt = Math.max(serverAt, stored.savedAt);
          layoutSavedSig = incomingSig;
          writeStoredLayout(incoming, layoutLocalSavedAt, false);
          renderLayoutList();
          pushLayoutToFrame();
          return;
        }
        const localWins = stored.dirty
          || serverAt < stored.savedAt
          || (serverAt === 0 && stored.savedAt === 0);
        if (localWins) {
          // Le serveur a perdu la composition (redémarrage Vercel) : on la restaure.
          editorLayout = stored.layout;
          layoutLocalSavedAt = stored.savedAt;
          layoutSavedSig = '';
          renderLayoutList();
          pushLayoutToFrame();
          scheduleLayoutSave(0);
          return;
        }
      }
      editorLayout = incoming;
      layoutLocalSavedAt = serverAt;
      layoutSavedSig = incomingSig;
      writeStoredLayout(incoming, serverAt, false);
      renderLayoutList();
      pushLayoutToFrame();
      return;
    }
    // Ne jamais écraser un déplacement / une sauvegarde en cours, ni un état
    // plus ancien que la sauvegarde qui vient d'aboutir.
    if (layoutDirty || layoutSaveBusy) return;
    if (Date.now() < layoutIgnoreUntil) return;
    const curSig = editorLayout ? JSON.stringify(editorLayout) : '';
    if (incomingSig === curSig) {
      if (serverAt > layoutLocalSavedAt) {
        layoutLocalSavedAt = serverAt;
        writeStoredLayout(editorLayout, layoutLocalSavedAt, false);
      }
      layoutSavedSig = incomingSig;
      return;
    }
    if (serverAt >= layoutLocalSavedAt) {
      // Modification venue du serveur (autre onglet, interrupteurs d'affichage…).
      editorLayout = incoming;
      layoutLocalSavedAt = serverAt;
      layoutSavedSig = incomingSig;
      writeStoredLayout(incoming, serverAt, false);
      renderLayoutList();
      pushLayoutToFrame();
      return;
    }
    // Le serveur est reparti avec une composition plus ancienne : on restaure la nôtre.
    scheduleLayoutSave(0);
  }
  function renderLayoutList() {
    const list = $('layoutBlockList');
    if (!list || !editorLayout) return;
    list.innerHTML = BLOCK_META.map(def => {
      const b = editorLayout[def.id];
      const selected = layoutSelectedId === def.id;
      return `<div class="layout-item${selected ? ' selected' : ''}${b.visible ? '' : ' hidden-block'}" data-layout-block="${def.id}">
        <span class="li-ico">${def.ico}</span>
        <span class="li-name">${def.label}</span>
        <span class="li-pos">x ${b.x} · y ${b.y} · ${Math.round(b.scale * 100)} %</span>
        <button type="button" class="li-toggle${b.visible ? '' : ' off'}" data-layout-toggle="${def.id}" title="${b.visible ? 'Masquer ce bloc' : 'Afficher ce bloc'}" aria-label="${b.visible ? 'Masquer ce bloc' : 'Afficher ce bloc'}">${b.visible ? '👁' : '🚫'}</button>
      </div>`;
    }).join('');
    const sel = layoutSelectedId && editorLayout[layoutSelectedId] ? layoutSelectedId : null;
    const box = $('layoutSelected');
    if (!sel) { box.hidden = true; return; }
    box.hidden = false;
    const def = BLOCK_META.find(d => d.id === sel);
    const b = editorLayout[sel];
    $('layoutSelName').textContent = `${def.ico} ${def.label}`;
    $('layoutSelPos').textContent = `x ${b.x} · y ${b.y}`;
    $('layoutScaleVal').textContent = `${Math.round(b.scale * 100)} %`;
    const range = $('layoutScale');
    if (document.activeElement !== range) range.value = String(b.scale);
  }
  function selectLayoutBlock(id, notifyFrame) {
    layoutSelectedId = id && editorLayout && editorLayout[id] ? id : null;
    renderLayoutList();
    if (notifyFrame !== false) postToLayoutFrame({ type: 'dtl-select', id: layoutSelectedId });
  }

  window.addEventListener('message', (ev) => {
    const frame = layoutFrame();
    if (!frame || ev.source !== frame.contentWindow) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'dtl-editor-ready') {
      pushLayoutToFrame();
      postToLayoutFrame({ type: 'dtl-select', id: layoutSelectedId });
    } else if (msg.type === 'dtl-select') {
      if (msg.id && editorLayout && editorLayout[msg.id] && layoutSelectedId !== msg.id) {
        layoutSelectedId = msg.id;
        renderLayoutList();
        postToLayoutFrame({ type: 'dtl-select', id: layoutSelectedId });
      }
    } else if (msg.type === 'dtl-layout-preview' || msg.type === 'dtl-layout-change') {
      editorLayout = normalizeLayout(msg.layout);
      renderLayoutList();
      if (msg.type === 'dtl-layout-change') scheduleLayoutSave(250);
      else if (!layoutDirty) $('layoutSaveState').textContent = 'Déplacement…';
    }
  });

  $('layoutBlockList').addEventListener('click', (e) => {
    if (!editorLayout) return;
    const toggle = e.target.closest('[data-layout-toggle]');
    if (toggle) {
      e.stopPropagation();
      const id = toggle.dataset.layoutToggle;
      if (!editorLayout[id]) return;
      editorLayout[id].visible = !editorLayout[id].visible;
      layoutSelectedId = id;
      renderLayoutList();
      pushLayoutToFrame();
      scheduleLayoutSave(150);
      return;
    }
    const item = e.target.closest('[data-layout-block]');
    if (item) selectLayoutBlock(item.dataset.layoutBlock, true);
  });

  $('layoutScale').addEventListener('input', () => {
    if (!editorLayout || !layoutSelectedId) return;
    const v = Math.round(Number($('layoutScale').value) * 100) / 100;
    editorLayout[layoutSelectedId].scale = Math.max(0.4, Math.min(2, v));
    $('layoutScaleVal').textContent = `${Math.round(editorLayout[layoutSelectedId].scale * 100)} %`;
    const item = document.querySelector(`[data-layout-block="${layoutSelectedId}"] .li-pos`);
    if (item) {
      const b = editorLayout[layoutSelectedId];
      item.textContent = `x ${b.x} · y ${b.y} · ${Math.round(b.scale * 100)} %`;
    }
    pushLayoutToFrame();
    scheduleLayoutSave(250);
  });

  $('layoutResetBlock').addEventListener('click', () => {
    if (!editorLayout || !layoutSelectedId) return;
    editorLayout[layoutSelectedId] = { x: 0, y: 0, scale: 1, visible: editorLayout[layoutSelectedId].visible };
    renderLayoutList();
    pushLayoutToFrame();
    scheduleLayoutSave(150);
  });

  $('btnLayoutReset').addEventListener('click', () => {
    if (!confirm('Réinitialiser la position, la taille et la visibilité de tous les blocs ?')) return;
    editorLayout = normalizeLayout(null);
    renderLayoutList();
    pushLayoutToFrame();
    scheduleLayoutSave(0);
    toast('Mise en page réinitialisée.', 'ok');
  });

  $('btnLayoutRefresh').addEventListener('click', () => {
    const frame = layoutFrame();
    if (!frame) return;
    frame.src = '/overlay?editor=1&t=' + Date.now();
  });

  // ── Application de l'état ─────────────────────────────────────────────────
  function applyState(st) {
    // Ignore un état plus ancien qu'un état déjà appliqué (réponse retardée ou
    // instance froide restée sur son amorçage rev 0).
    const rev = Number(st && st.rev) || 0;
    if (lastStateRev > 0 && rev < lastStateRev) return;
    if (rev > lastStateRev) lastStateRev = rev;
    if (st && st.sync) lastSync = st.sync;
    state = st;
    serverOffset = (st.serverNow || Date.now()) - Date.now();

    // TikTok status
    const tk = st.tiktok || { status: 'disconnected', username: '', error: '' };
    const pill = $('statusPill');
    const statusText = $('statusText');
    const tkState = $('tkState');
    pill.classList.remove('on', 'warn', 'err');
    tkState.classList.remove('on', 'warn', 'err');
    if (tk.status === 'connected') {
      pill.classList.add('on'); statusText.textContent = 'TikTok connecté • @' + tk.username;
      tkState.classList.add('on'); tkState.textContent = 'Connecté';
    } else if (tk.status === 'connecting') {
      pill.classList.add('warn'); statusText.textContent = 'Connexion TikTok…';
      tkState.classList.add('warn'); tkState.textContent = 'Connexion…';
    } else if (tk.status === 'reconnecting') {
      const inSec = Number(tk.retryInSec) || 0;
      pill.classList.add('warn'); statusText.textContent = 'Reconnexion TikTok' + (inSec > 0 ? ' dans ' + inSec + ' s' : '…');
      tkState.classList.add('warn'); tkState.textContent = 'Reconnexion' + (inSec > 0 ? ' (' + inSec + ' s)' : '…');
    } else if (tk.status === 'error') {
      pill.classList.add('err'); statusText.textContent = 'Erreur de connexion TikTok';
      tkState.classList.add('err'); tkState.textContent = 'Erreur';
    } else {
      statusText.textContent = 'TikTok déconnecté';
      tkState.textContent = 'Déconnecté';
    }

    const btnConnect = $('btnConnect');
    if (tk.status === 'connecting') { btnConnect.disabled = true; btnConnect.textContent = 'Connexion…'; }
    else { btnConnect.disabled = false; btnConnect.textContent = tk.status === 'connected' || tk.status === 'reconnecting' ? 'Reconnecter' : 'Connecter'; }
    $('disconnectRow').hidden = !(tk.status === 'connected' || tk.status === 'connecting' || tk.status === 'reconnecting' || tk.status === 'error');
    const errBox = $('tkError');
    if (tk.error) {
      const linked = esc(tk.error).replace(/https?:\/\/[^\s<]+/g, (url) => {
        const clean = url.replace(/[.,;:!?)]+$/, '');
        const tail = url.slice(clean.length);
        return `<a href="${clean}" target="_blank" rel="noopener">${clean}</a>${tail}`;
      });
      errBox.hidden = false;
      errBox.innerHTML = '⚠️ ' + linked;
    } else { errBox.hidden = true; errBox.innerHTML = ''; }

    // Champs connexion
    const uInp = $('tkUsername');
    if (!isEditing(uInp)) uInp.value = st.settings.username || tk.username || '';
    const adv = st.tiktokAdvanced || {};
    [['tkApiKey', adv.apiKey], ['tkSessionId', adv.sessionId], ['tkTargetIdc', adv.ttTargetIdc]].forEach(([id, val]) => {
      const el = $(id);
      if (!isEditing(el)) el.value = val || '';
    });
    const autoEl = $('tkAutoReconnect');
    if (!isEditing(autoEl)) autoEl.checked = st.settings.tiktokAutoReconnect !== false;

    // Stats
    const stats = st.stats || {};
    $('statViewers').textContent = nf.format(stats.viewers || 0);
    $('statLikes').textContent = nf.format(stats.likes || 0);
    $('statGifts').textContent = nf.format(stats.giftEvents || 0);
    $('statDiamonds').textContent = nf.format(stats.diamonds || 0);
    $('statRounds').textContent = nf.format(stats.rounds || 0);
    $('statCorrect').textContent = nf.format(stats.correctGuesses || 0);

    // Jeu
    const cur = st.current;
    $('roundTag').textContent = 'Logo #' + (st.round || 0);
    $('ctrlRoundBadge').textContent = '#' + (st.round || 0);

    if (cur) {
      const key = (st.round || 0) + ':' + cur.id;
      if (key !== ctrlKey) loadCtrlLogo(cur, key);
      $('ctrlIdle').classList.remove('show');
    } else {
      ctrlLoadSeq += 1;
      ctrlKey = null;
      ctrlImgReady = false;
      ctrlRenderer.clear();
      $('ctrlLoading').classList.remove('show');
      $('ctrlIdle').classList.add('show');
    }

    $('answerName').textContent = cur ? (cur.name || '—') : '—';
    if (cur) {
      const parts = [];
      if (cur.cat) parts.push('Catégorie : ' + cur.cat);
      if (cur.aliases && cur.aliases.length) parts.push('Réponses : ' + cur.aliases.slice(0, 5).join(', '));
      $('answerMeta').textContent = parts.join(' • ');
    } else {
      $('answerMeta').textContent = '';
    }

    const revealed = st.phase === 'revealed';
    const paused = !!(cur && st.paused && st.phase === 'playing');
    $('ctrlPreviewCard').classList.toggle('revealed', revealed);
    $('ctrlPaused').classList.toggle('show', paused);

    const winnerEl = $('ctrlWinner');
    if (st.winner && revealed) {
      winnerEl.innerHTML = `🏆 Premier trouveur : <b>@${esc(st.winner.nickname)}</b> (+${st.winner.points} pts)`;
    } else if (st.winner) {
      winnerEl.innerHTML = `🥇 <b>@${esc(st.winner.nickname)}</b> a trouvé en premier — révélation à la fin du chrono.`;
    } else if (revealed) {
      winnerEl.textContent = '💡 Réponse révélée (personne n\'a trouvé).';
    } else {
      winnerEl.textContent = cur ? 'Aucun trouveur pour ce logo pour l\'instant…' : '';
    }

    const btnPause = $('btnPause');
    btnPause.disabled = !cur || st.phase !== 'playing';
    btnPause.textContent = paused ? '▶ Reprendre' : '⏸ Pause';
    $('btnReveal').disabled = !cur || revealed;

    // Réglages
    const settings = st.settings || {};
    lastSettings = settings;
    if (window.LiveAudio && typeof window.LiveAudio.setMix === 'function') {
      window.LiveAudio.setMix({
        master: typeof settings.masterVolume === 'number' ? settings.masterVolume : 0.85,
        alerts: typeof settings.alertsVolume === 'number' ? settings.alertsVolume : 1,
        voice: typeof settings.voiceVolume === 'number' ? settings.voiceVolume : 1,
      });
    }
    renderAudioUi();
    document.querySelectorAll('[data-setting]').forEach(el => {
      if (el.type === 'range') {
        if (!isEditing(el)) { el.value = settings[el.dataset.setting]; setSettingLabel(el.dataset.setting, settings[el.dataset.setting]); }
      } else if (el.type === 'checkbox') {
        if (!isEditing(el)) el.checked = !!settings[el.dataset.setting];
      } else if (el.tagName === 'SELECT') {
        if (!isEditing(el)) el.value = settings[el.dataset.setting];
      }
    });
    syncLabelsFromState(settings);

    syncLayoutFromState(settings);
    renderBoards(st);
    renderCustomLogos(st);
    syncSoundsUI(st);
    syncMusicUI(settings);
    renderMusicPickStatus(st);

    if (st.logoStats) {
      const ls = st.logoStats;
      $('logoStatsText').textContent = `${ls.builtinCount} logos inclus (${ls.simpleIconCount} vectoriels) • ${ls.customCount} perso`;
    }
    if (window.ServerCheck) window.ServerCheck.noteState();
    applyLive(true);
  }

  // ── Progression interpolée localement ─────────────────────────────────────
  function computeProgress(now) {
    if (!state || !state.current) return 0;
    if (state.phase === 'revealed') return 1;
    const c = state.clock;
    if (!c) return Number(state.progress) || 0;
    const dur = Math.max(1000, Number(c.roundDurationMs) || 75000);
    const elapsed = (state.paused || c.paused) ? 0 : Math.max(0, now - (Number(c.anchorAt) || 0));
    const p = (Number(c.progressBase) || 0) + elapsed / dur;
    return Math.max(0, Math.min(1, p));
  }

  function computeBlock(p) {
    if (!state) return 1;
    if (state.phase === 'revealed' || p >= 0.999) return 1;
    const c = state.clock || {};
    const start = Number.isFinite(Number(c.startBlock))
      ? Math.max(1, Number(c.startBlock))
      : 1 + Math.round(179 * (Math.max(0, Math.min(100, Number(c.startBlur) || 0)) / 100));
    return Math.max(1, 1 + Math.round((start - 1) * (1 - p)));
  }

  let pillSig = '';
  function applyLive(force) {
    if (!state) return;
    const now = Date.now() + serverOffset;
    const p = computeProgress(now);
    const b = computeBlock(p);
    const pctText = Math.round(p * 100) + '%';
    const fill = $('ctrlProgressFill');
    if (fill.style.width !== pctText) fill.style.width = pctText;
    if ($('ctrlProgressPct').textContent !== pctText) $('ctrlProgressPct').textContent = pctText;

    const cur = state.current;
    const revealed = state.phase === 'revealed';
    const paused = !!(cur && state.paused && state.phase === 'playing');
    let pillText = 'En attente';
    let pillCls = '';
    if (cur) {
      if (paused) { pillText = 'En pause'; pillCls = 'paused'; }
      else if (revealed) { pillText = 'Révélé'; pillCls = 'revealed'; }
      else if (p >= 0.999) { pillText = 'Révélation…'; pillCls = 'revealed'; }
      else { pillText = 'En jeu'; }
    }
    const sig = pillText + '|' + pillCls;
    if (sig !== pillSig) {
      pillSig = sig;
      const phasePill = $('phasePill');
      phasePill.classList.remove('revealed', 'paused');
      if (pillCls) phasePill.classList.add(pillCls);
      phasePill.textContent = pillText;
    }

    if (force || b !== liveBlock) {
      liveBlock = b;
      if (ctrlImgReady && cur) ctrlRenderer.draw(b);
    }
    updateCountdown(p);
  }

  function updateCountdown(progress) {
    if (!state) return;
    const now = Date.now() + serverOffset;
    const p = progress == null ? computeProgress(now) : progress;
    const el = $('ctrlCountdown');
    let text = '';
    if (state.phase === 'revealed' && state.nextAt) {
      text = 'Prochain logo dans ' + Math.max(0, Math.ceil((state.nextAt - now) / 1000)) + ' s';
    } else if (state.phase === 'playing' && p >= 0.999) {
      text = state.nextAt
        ? 'Révélation • suivant dans ' + Math.max(0, Math.ceil((state.nextAt - now) / 1000)) + ' s'
        : 'Révélation du logo…';
    } else if (state.phase === 'playing' && state.paused) {
      text = 'Jeu en pause';
    } else if (state.phase === 'playing') {
      text = state.settings.autoNext ? 'En cours…' : 'Mode manuel';
    } else if (state.phase === 'idle') {
      text = 'Clique sur « Nouveau logo »';
    }
    if (el.textContent !== text) el.textContent = text;
  }
  setInterval(() => applyLive(false), 200);

  // ── Connexion WebSocket + polling de secours ──────────────────────────────
  function noteStateArrived() {
    awaitingState = false;
    lastStateAt = Date.now();
    if (connWarnTimer) { clearTimeout(connWarnTimer); connWarnTimer = null; }
    if (healthTimer) { clearTimeout(healthTimer); healthTimer = null; }
  }

  function stopPolling() {
    pollActive = false;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  async function pollState() {
    if (!pollActive) return;
    try {
      // POST : le snapshot connu est renvoyé pour synchroniser l'instance
      // Vercel qui répond (plusieurs instances isolées en parallèle).
      const res = await fetch('/api/state?role=control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-dtl-role': 'control' },
        cache: 'no-store',
        body: JSON.stringify({ role: 'control', sync: lastSync || null }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.settings && pollActive) {
          reconnectDelay = 800;
          noteStateArrived();
          applyState(data);
        }
      }
    } catch { /* serveur injoignable : le timer de reconnexion gère le message */ }
    if (pollActive) pollTimer = setTimeout(pollState, 700);
  }

  function startPolling() {
    if (isFileMode) return;
    if (pollActive) return;
    pollActive = true;
    pollState();
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(Math.round(reconnectDelay * 1.5), 5000);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWS(); }, delay);
  }

  function scheduleHealthCheck() {
    if (healthTimer) return;
    healthTimer = setTimeout(() => {
      healthTimer = null;
      if (awaitingState && window.ServerCheck) window.ServerCheck.verify();
    }, 4500);
  }

  function armOfflineWarning() {
    if (connWarnTimer) return;
    // On n'affiche l'alerte que si aucun état (WebSocket ou polling) n'arrive
    // pendant 2,5 s : sur Vercel le polling continue de rafraîchir le studio.
    connWarnTimer = setTimeout(() => {
      connWarnTimer = null;
      if (Date.now() - lastStateAt < 2300) return;
      const pill = $('statusPill');
      pill.classList.remove('on', 'warn'); pill.classList.add('err');
      $('statusText').textContent = 'Serveur déconnecté — reconnexion…';
    }, 2500);
  }

  async function initRealtime() {
    if (isFileMode) return;
    // Sur Vercel, /api/health indique ws:false : inutile de tenter un WebSocket
    // (qui échouerait en 404 et polluerait la console) — le polling suffit.
    let tryWs = true;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        if (info && info.ws === false) tryWs = false;
      }
    } catch { /* serveur momentanément injoignable : on tentera le WS, le polling continue */ }
    if (tryWs) connectWS();
  }

  function connectWS() {
    if (isFileMode) return; // fichier ouvert directement : pas de serveur, la bannière explique quoi faire
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    awaitingState = !state;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try { ws = new WebSocket(`${proto}://${location.host}/ws?role=control`); }
    catch { ws = null; startPolling(); armOfflineWarning(); scheduleReconnect(); scheduleHealthCheck(); return; }

    ws.onopen = () => {
      reconnectDelay = 800;
    };
    ws.onmessage = (msg) => {
      let data;
      try { data = JSON.parse(msg.data); } catch { return; }
      if (data.type === 'state') {
        noteStateArrived();
        stopPolling();
        reconnectDelay = 800;
        applyState(data);
      }
    };
    ws.onclose = () => {
      ws = null;
      startPolling();
      if (!state) armOfflineWarning();
      scheduleReconnect();
      scheduleHealthCheck();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  // Si le WebSocket reste ouvert mais silencieux, le polling prend le relais.
  setInterval(() => {
    if (isFileMode) return;
    if (!pollActive && Date.now() - lastStateAt > 2500) startPolling();
  }, 1500);

  // Polling immédiat (fonctionne partout, y compris sur Vercel), puis le
  // WebSocket arrête le polling dès qu'un état arrive en temps réel.
  startPolling();
  initRealtime();

  // ── Actions jeu ───────────────────────────────────────────────────────────
  $('btnNext').addEventListener('click', async () => {
    try { await API.post('/api/game/next'); toast('Nouveau logo lancé !', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  });
  $('btnReveal').addEventListener('click', async () => {
    try { await API.post('/api/game/reveal'); toast('Réponse révélée.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  });
  $('btnPause').addEventListener('click', async () => {
    try {
      const paused = !(state && state.paused);
      await API.post('/api/game/pause', { paused });
    } catch (e) { toast(e.message, 'err'); }
  });
  $('btnResetGame').addEventListener('click', async () => {
    if (!confirm('Réinitialiser le jeu en direct ? Le jeu repart au logo #1 (pause et révélation annulées, classements conservés).')) return;
    const btn = $('btnResetGame');
    btn.disabled = true;
    try {
      await API.post('/api/game/reset');
      toast('Jeu réinitialisé : logo #1 relancé.', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  });

  // ── Connexion TikTok ──────────────────────────────────────────────────────
  $('connectForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('tkUsername').value.trim().replace(/^@+/, '');
    if (!username) { toast('Entre ton pseudo TikTok.', 'err'); return; }
    const btn = $('btnConnect');
    btn.disabled = true; btn.textContent = 'Connexion…';
    try {
      await API.post('/api/connect', {
        username,
        apiKey: $('tkApiKey').value.trim(),
        sessionId: $('tkSessionId').value.trim(),
        ttTargetIdc: $('tkTargetIdc').value.trim(),
        autoReconnect: $('tkAutoReconnect').checked,
      });
      toast('Connecté au live de @' + username + ' ! 🎉', 'ok');
    } catch (err) {
      toast(err.message, 'err');
      $('btnConnect').disabled = false;
      $('btnConnect').textContent = 'Connecter';
    }
  });

  $('btnDisconnect').addEventListener('click', async () => {
    try { await API.post('/api/disconnect'); toast('Déconnecté de TikTok.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  });

  $('tkAutoReconnect').addEventListener('change', async () => {
    const el = $('tkAutoReconnect');
    markBusy(el);
    try { await API.post('/api/settings', { tiktok: { autoReconnect: el.checked } }); }
    catch (e) { toast(e.message, 'err'); }
    finally { unmarkBusySoon(el); }
  });

  // ── Réglages ──────────────────────────────────────────────────────────────
  // Raccourcis de floutage initial (met à jour le curseur puis enregistre).
  document.querySelectorAll('#blurPresets [data-blur]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pct = Number(btn.dataset.blur);
      if (!Number.isFinite(pct)) return;
      const range = $('setStartBlur');
      range.value = String(pct);
      setSettingLabel('startBlur', pct);
      markBusy(range);
      clearTimeout(range._timer);
      range._timer = setTimeout(async () => {
        try { await API.post('/api/settings', { startBlur: pct }); }
        catch (e) { toast(e.message, 'err'); }
        finally { unmarkBusySoon(range, 500); }
      }, 120);
    });
  });

  document.querySelectorAll('[data-setting]').forEach(el => {
    const key = el.dataset.setting;
    if (el.id === 'tkAutoReconnect') return;
    const isRange = el.type === 'range';
    el.addEventListener(isRange ? 'input' : 'change', () => {
      const value = el.type === 'checkbox' ? el.checked : isRange ? Number(el.value) : el.value;
      if (isRange) setSettingLabel(key, value);
      markBusy(el);
      clearTimeout(el._timer);
      const send = async () => {
        try { await API.post('/api/settings', { [key]: value }); }
        catch (e) { toast(e.message, 'err'); }
        finally { unmarkBusySoon(el, 500); }
      };
      if (isRange) el._timer = setTimeout(send, 150);
      else send();
    });
  });

  // ── Classements ───────────────────────────────────────────────────────────
  document.querySelectorAll('[data-reset]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const which = btn.dataset.reset;
      try {
        await API.post('/api/leaderboards/reset', { which });
        toast(which === 'gifts' ? 'Classement des cadeaux réinitialisé.' : 'Classement des devineurs réinitialisé.', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
  });
  $('btnResetAll').addEventListener('click', async () => {
    if (!confirm('Réinitialiser tous les classements et statistiques ?')) return;
    try { await API.post('/api/leaderboards/reset', { which: 'all' }); toast('Classements réinitialisés.', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  });

  // ── Centre audio ──────────────────────────────────────────────────────────
  function renderAudioUi(s) {
    const st = s || (window.LiveAudio && typeof window.LiveAudio.getState === 'function'
      ? window.LiveAudio.getState()
      : { unlocked: false, supported: false });
    if (!st) return;
    const unlocked = !!st.unlocked;
    const supported = st.supported !== false;
    const icon = $('audioIcon');
    if (icon) {
      icon.textContent = !supported ? '🔇' : unlocked ? '🔊' : '🔈';
      icon.classList.toggle('on', unlocked);
    }
    const txt = $('audioStateText');
    if (txt) {
      txt.textContent = !supported
        ? 'Ce navigateur ne prend pas en charge le moteur audio.'
        : unlocked
          ? 'Son actif sur cette page : les aperçus et tests fonctionnent. Pour le direct, active aussi le son dans l\'overlay s\'il affiche « Activer le son ».'
          : 'Son en attente sur cette page : clique sur « Activer le son » pour autoriser les aperçus et tests (et fais de même dans l\'overlay si besoin).';
    }
    const btn = $('btnAudioUnlock');
    if (btn) {
      btn.disabled = unlocked || !supported;
      btn.textContent = unlocked ? 'Son actif ✓' : 'Activer le son';
    }
    const pill = $('audioPill');
    if (pill) {
      pill.classList.toggle('on', unlocked);
      pill.classList.toggle('off', !unlocked);
      const pTxt = $('audioPillText');
      if (pTxt) pTxt.textContent = !supported ? 'Son indisponible' : unlocked ? 'Son actif' : 'Activer le son';
    }
  }
  function initAudioUi() {
    const unlock = () => { if (window.LiveAudio) window.LiveAudio.unlock(); };
    if (window.LiveAudio && typeof window.LiveAudio.onChange === 'function') {
      window.LiveAudio.onChange(renderAudioUi);
    } else {
      renderAudioUi({ unlocked: false, supported: false });
    }
    const btn = $('btnAudioUnlock');
    if (btn) btn.addEventListener('click', () => { unlock(); renderAudioUi(); });
    const pill = $('audioPill');
    if (pill) pill.addEventListener('click', unlock);
    const tAlert = $('btnAudioTest');
    if (tAlert) tAlert.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio && state && state.sounds) window.LiveAudio.play('win', 0, state.sounds);
      else if (window.LiveAudio) window.LiveAudio.testMelody();
    });
    const tVoice = $('btnAudioVoiceTest');
    if (tVoice) tVoice.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio) window.LiveAudio.speak('Bonjour ! Le son du live fonctionne.');
    });
    const tMelody = $('btnAudioMelody');
    if (tMelody) tMelody.addEventListener('click', () => {
      unlock();
      if (window.LiveAudio) window.LiveAudio.testMelody();
    });
    renderAudioUi();
  }
  initAudioUi();

  // ── Sons ──────────────────────────────────────────────────────────────────
  const soundRows = document.querySelector('.sound-rows');
  soundRows.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const row = btn.closest('.sound-row');
    const target = row.dataset.target;
    const action = btn.dataset.action;
    const input = row.querySelector('[data-url]');

    if (action === 'test') {
      window.LiveAudio.unlock();
      if (!state || !state.sounds) return;
      if (row.dataset.kind === 'win') window.LiveAudio.play('win', 0, state.sounds);
      else window.LiveAudio.play('gift', Number(row.dataset.tier), state.sounds);
      return;
    }
    if (action === 'save-url') {
      const url = input.value.trim();
      if (!url) { toast('Colle un lien MyInstant ou un lien .mp3.', 'err'); return; }
      markBusy(input);
      try {
        const res = await API.post('/api/sounds/url', { target, url });
        input.value = res.url || url;
        toast('Son enregistré ! Clique sur « Tester » pour l\'écouter.', 'ok');
      } catch (err) { toast(err.message, 'err'); }
      finally { unmarkBusySoon(input, 700); }
      return;
    }
    if (action === 'reset') {
      markBusy(input);
      try { await API.post('/api/sounds/reset', { target }); toast('Son réinitialisé (synthé intégré).', 'ok'); }
      catch (err) { toast(err.message, 'err'); }
      finally { unmarkBusySoon(input, 700); }
    }
  });
  soundRows.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-file]');
    if (!input || !input.files || !input.files[0]) return;
    const row = input.closest('.sound-row');
    const target = row.dataset.target;
    const fd = new FormData();
    fd.append('audio', input.files[0]);
    fd.append('target', target);
    markBusy(row);
    try {
      await API.post('/api/sounds/upload', fd);
      toast('Fichier audio importé ! Clique sur « Tester ».', 'ok');
    } catch (err) { toast(err.message, 'err'); }
    finally { input.value = ''; unmarkBusySoon(row, 700); }
  });

  // ── Musique de fond : événements ──────────────────────────────────────────
  $('musicUrl').addEventListener('input', (e) => {
    musicUrlDirty = true;
    updateMusicHint(e.target.value);
  });
  $('musicUrl').addEventListener('change', () => {
    const el = $('musicUrl');
    if (el.value.trim() === String(lastMusicSettings.url || '').trim()) {
      musicUrlDirty = false;
      return;
    }
    saveMusicUrl(false);
  });
  $('btnMusicSave').addEventListener('click', () => saveMusicUrl(true));
  $('btnMusicTest').addEventListener('click', () => {
    if (musicPreviewOn) stopMusicPreview();
    else startMusicPreview();
  });
  $('btnMusicNext').addEventListener('click', async () => {
    try {
      await API.post('/api/music/next');
      if (musicPreviewOn && musicPreviewPlayer) {
        try { musicPreviewPlayer.next(); } catch { /* ignore */ }
      }
      toast('Musique suivante ⏭', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  const btnMusicPlay = $('btnMusicPlay');
  if (btnMusicPlay) {
    btnMusicPlay.addEventListener('click', async () => {
      if (musicSavePending) { try { await musicSavePending; } catch { /* ignore */ } }
      const ta = $('musicUrl');
      const typed = ta ? ta.value.trim() : '';
      if (typed && typed !== String(lastMusicSettings.url || '').trim()) {
        const saved = await saveMusicUrl(false);
        if (!saved) return;
      }
      btnMusicPlay.disabled = true;
      markBusy(btnMusicPlay);
      try {
        const res = await API.post('/api/music/play');
        const music = res && res.music ? res.music : null;
        if (music) lastMusicSettings = { ...lastMusicSettings, ...music };
        const builtin = music && music.url === 'builtin' && !typed;
        toast(builtin ? 'Musique intégrée lancée dans l\'overlay ! 🎵' : 'Musique lancée dans l\'overlay ! 🎵', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btnMusicPlay.disabled = false;
        unmarkBusySoon(btnMusicPlay, 500);
      }
    });
  }
  const btnMusicReset = $('btnMusicReset');
  if (btnMusicReset) {
    btnMusicReset.addEventListener('click', async () => {
      if (!confirm('Réinitialiser la musique de fond (lien, volume et réglages) ? La musique s\'arrête dans l\'overlay.')) return;
      btnMusicReset.disabled = true;
      markBusy(btnMusicReset);
      try {
        // Attendre un éventuel enregistrement du lien en cours pour que le
        // reset soit bien la dernière opération côté serveur.
        if (musicSavePending) { try { await musicSavePending; } catch { /* ignore */ } }
        const res = await API.post('/api/music/reset');
        if (musicPreviewOn) stopMusicPreview();
        const ta = $('musicUrl');
        if (ta) ta.value = '';
        musicUrlDirty = false;
        const music = res && res.music ? res.music : null;
        if (music) syncMusicUI({ ...(lastSettings || {}), music });
        toast('Musique réinitialisée.', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btnMusicReset.disabled = false;
        unmarkBusySoon(btnMusicReset, 500);
      }
    });
  }
  const musicReqDiamonds = $('musicRequestDiamonds');
  if (musicReqDiamonds) {
    musicReqDiamonds.addEventListener('input', () => {
      let v = Math.round(Number(musicReqDiamonds.value));
      if (!Number.isFinite(v)) v = 0;
      v = Math.max(0, Math.min(1000000, v));
      lastMusicSettings = { ...lastMusicSettings, requestDiamonds: v };
      markBusy(musicReqDiamonds);
      clearTimeout(musicReqDiamonds._timer);
      musicReqDiamonds._timer = setTimeout(async () => {
        try { await API.post('/api/settings', { music: { requestDiamonds: v } }); }
        catch (err) { toast(err.message, 'err'); }
        finally { unmarkBusySoon(musicReqDiamonds, 500); }
      }, 250);
    });
    musicReqDiamonds.addEventListener('change', () => {
      const v = Math.max(0, Math.min(1000000, Math.round(Number(musicReqDiamonds.value) || 0)));
      musicReqDiamonds.value = String(v);
    });
  }

  $('musicVolume').addEventListener('input', (e) => {
    const el = e.target;
    const vol = Math.max(0, Math.min(1, Number(el.value) || 0));
    $('musicVolumeVal').textContent = Math.round(vol * 100) + ' %';
    lastMusicSettings = { ...lastMusicSettings, volume: vol };
    if (musicPreviewOn && musicPreviewPlayer) {
      musicPreviewPlayer.apply({
        url: musicPreviewSourceUrl,
        volume: vol,
        enabled: true,
        master: typeof lastSettings.masterVolume === 'number' ? lastSettings.masterVolume : 1,
        fallbackBuiltin: lastMusicSettings.fallbackBuiltin !== false,
      });
    }
    markBusy(el);
    clearTimeout(el._timer);
    el._timer = setTimeout(async () => {
      try { await API.post('/api/settings', { music: { volume: vol } }); }
      catch (err) { toast(err.message, 'err'); }
      finally { unmarkBusySoon(el, 500); }
    }, 150);
  });
  $('musicVolume').addEventListener('change', () => {
    if (!musicPreviewOn) renderMusicSummary();
  });

  $('musicEnabled').addEventListener('change', async (e) => {
    const el = e.target;
    const enabled = !!el.checked;
    lastMusicSettings = { ...lastMusicSettings, enabled };
    markBusy(el);
    try {
      await API.post('/api/settings', { music: { enabled } });
      if (!musicPreviewOn) renderMusicSummary();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      unmarkBusySoon(el, 500);
    }
  });

  const musicFallbackChk = $('musicFallbackBuiltin');
  if (musicFallbackChk) {
    musicFallbackChk.addEventListener('change', async (e) => {
      const el = e.target;
      const fallbackBuiltin = !!el.checked;
      lastMusicSettings = { ...lastMusicSettings, fallbackBuiltin };
      markBusy(el);
      try {
        await API.post('/api/settings', { music: { fallbackBuiltin } });
        toast(fallbackBuiltin ? 'Musique intégrée activée en secours.' : 'Musique intégrée désactivée en secours.', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        unmarkBusySoon(el, 500);
      }
    });
  }
  const btnMusicBuiltin = $('btnMusicBuiltin');
  if (btnMusicBuiltin) {
    btnMusicBuiltin.addEventListener('click', () => {
      const ta = $('musicUrl');
      if (!ta) return;
      ta.value = 'builtin';
      updateMusicHint(ta.value);
      saveMusicUrl(true);
    });
  }

  // ── Simulateur ────────────────────────────────────────────────────────────
  async function sendSimGift() {
    const body = {
      username: $('simGiftUser').value.trim() || 'Testeur',
      giftName: $('simGiftName').value.trim() || 'Rose',
      diamonds: Math.max(0, Number($('simGiftDiamonds').value) || 0),
      count: Math.max(1, Number($('simGiftCount').value) || 1),
    };
    try {
      const res = await API.post('/api/simulate/gift', body);
      toast(`Cadeau test : ${body.giftName} x${body.count} (${body.diamonds * body.count} 💎) ✓`, 'ok');
      return res;
    } catch (e) { toast(e.message, 'err'); }
  }
  document.querySelectorAll('.chip[data-gift]').forEach(chip => {
    chip.addEventListener('click', () => {
      $('simGiftName').value = chip.dataset.gift;
      $('simGiftDiamonds').value = chip.dataset.diamonds;
      $('simGiftCount').value = chip.dataset.count;
      sendSimGift();
    });
  });
  $('simGiftForm').addEventListener('submit', (e) => { e.preventDefault(); sendSimGift(); });

  async function sendSimChat(message) {
    const username = $('simChatUser').value.trim() || 'Testeur';
    if (!message) { toast('Écris un message.', 'err'); return; }
    try {
      const res = await API.post('/api/simulate/guess', { username, message });
      if (res.correct && res.alreadyFound) toast('Ce joueur a déjà trouvé pour cette manche (pas de points en double).', '');
      else if (res.correct) toast(`Bonne réponse ! +${res.points} pts 🎉`, 'ok');
      else toast('Message envoyé (pas la bonne réponse).', '');
      $('simChatMessage').value = '';
    } catch (e) { toast(e.message, 'err'); }
  }
  $('simChatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendSimChat($('simChatMessage').value.trim());
  });
  $('btnSimCorrect').addEventListener('click', () => {
    const answer = state && state.current && state.current.name;
    if (!answer) { toast('Aucun logo en cours.', 'err'); return; }
    $('simChatMessage').value = answer;
    sendSimChat(answer);
  });

  // ── Logos personnalisés ───────────────────────────────────────────────────
  $('customLogoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('clName').value.trim();
    const aliases = $('clAliases').value.trim();
    const url = $('clUrl').value.trim();
    const file = $('clFile').files[0];
    if (name.length < 2) { toast('Donne un nom au logo (2 caractères minimum).', 'err'); return; }
    if (!file && !url) { toast('Ajoute une image (fichier ou URL).', 'err'); return; }
    const fd = new FormData();
    fd.append('name', name);
    fd.append('aliases', aliases);
    if (url) fd.append('imageUrl', url);
    if (file) fd.append('image', file);
    const btn = $('btnAddLogo');
    btn.disabled = true;
    try {
      await API.post('/api/logos/custom', fd);
      toast(`Logo « ${name} » ajouté au tirage !`, 'ok');
      $('customLogoForm').reset();
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; }
  });

  $('customLogoList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-logo]');
    if (!btn) return;
    if (!confirm('Supprimer ce logo personnalisé ?')) return;
    try {
      await API.del('/api/logos/custom/' + encodeURIComponent(btn.dataset.delLogo));
      toast('Logo supprimé.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  const btnLogoReset = $('btnLogoReset');
  if (btnLogoReset) {
    btnLogoReset.addEventListener('click', async () => {
      const list = state && Array.isArray(state.customLogos) ? state.customLogos : [];
      const count = list.length;
      const label = count
        ? `Supprimer les ${count} logo${count > 1 ? 's' : ''} personnalisé${count > 1 ? 's' : ''} de la liste ?`
        : 'Réinitialiser la liste des logos personnalisés ?';
      if (!confirm(label + (count ? '\nCette action est irréversible.' : ''))) return;
      btnLogoReset.disabled = true;
      markBusy(btnLogoReset);
      try {
        const res = await API.post('/api/logos/reset');
        const removed = res && Number.isFinite(Number(res.removed)) ? Number(res.removed) : count;
        customSig = ''; // force le rafraîchissement de la liste dès le prochain état
        renderCustomLogos({ customLogos: [] });
        toast(removed ? `Liste des logos réinitialisée (${removed} supprimé${removed > 1 ? 's' : ''}).` : 'Liste des logos déjà vide.', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btnLogoReset.disabled = false;
        unmarkBusySoon(btnLogoReset, 500);
      }
    });
  }
})();
