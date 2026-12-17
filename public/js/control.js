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
  $('copyOverlayBtn2').addEventListener('click', copyOverlayUrl);

  // ── API ───────────────────────────────────────────────────────────────────
  const API = {
    async request(method, path, body) {
      const opts = { method, headers: {} };
      if (body instanceof FormData) opts.body = body;
      else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
      const res = await fetch(path, opts);
      let data = {};
      try { data = await res.json(); } catch { /* ignore */ }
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
  let serverOffset = 0;
  let ws = null;
  const ctrlRenderer = new window.PixelRenderer($('ctrlCanvas'));
  let ctrlKey = null;
  let ctrlLoadSeq = 0;
  let ctrlImgReady = false;
  let boardsSig = '';
  let customSig = '';
  let soundSig = '';
  let liveBlock = 1;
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
    if (key === 'boostPerDiamond') return fmtNum(value) + ' %';
    if (key === 'startPixel') return Math.round(value) + ' px';
    if (key === 'masterVolume') return Math.round(value * 100) + ' %';
    return String(value);
  }
  function setSettingLabel(key, value) {
    const el = document.querySelector(`[data-val-for="${key}"]`);
    if (el) el.textContent = fmtSetting(key, value);
    if (key === 'boostPerDiamond') {
      const hint = $('boostHint');
      if (hint) hint.textContent = `Un cadeau de 100 💎 ajoute ${fmtNum(Number(value) * 100)} % de révélation.`;
    }
  }
  function syncLabelsFromState(settings) {
    for (const key of ['roundDuration', 'nextDelay', 'boostPerDiamond', 'startPixel', 'masterVolume']) {
      setSettingLabel(key, settings[key]);
    }
  }

  // ── Prévisualisation ──────────────────────────────────────────────────────
  async function loadCtrlLogo(cur, key) {
    const seq = ++ctrlLoadSeq;
    ctrlKey = key;
    ctrlImgReady = false;
    $('ctrlLoading').classList.add('show');
    try {
      await ctrlRenderer.load(cur.imageUrl + '?r=' + encodeURIComponent(key));
      if (seq !== ctrlLoadSeq) return;
      ctrlImgReady = true;
      $('ctrlLoading').classList.remove('show');
      applyLive(true);
    } catch (err) {
      if (seq !== ctrlLoadSeq) return;
      try {
        await new Promise(r => setTimeout(r, 700));
        await ctrlRenderer.load(cur.imageUrl + '?r=' + encodeURIComponent(key) + '&retry=1');
        if (seq !== ctrlLoadSeq) return;
        ctrlImgReady = true;
        $('ctrlLoading').classList.remove('show');
        applyLive(true);
      } catch (err2) {
        if (seq !== ctrlLoadSeq) return;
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

  // ── Application de l'état ─────────────────────────────────────────────────
  function applyState(st) {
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
    } else if (tk.status === 'error') {
      pill.classList.add('err'); statusText.textContent = 'Erreur de connexion TikTok';
      tkState.classList.add('err'); tkState.textContent = 'Erreur';
    } else {
      statusText.textContent = 'TikTok déconnecté';
      tkState.textContent = 'Déconnecté';
    }

    const btnConnect = $('btnConnect');
    if (tk.status === 'connecting') { btnConnect.disabled = true; btnConnect.textContent = 'Connexion…'; }
    else { btnConnect.disabled = false; btnConnect.textContent = tk.status === 'connected' ? 'Reconnecter' : 'Connecter'; }
    $('disconnectRow').hidden = !(tk.status === 'connected' || tk.status === 'connecting');
    const errBox = $('tkError');
    if (tk.error) { errBox.hidden = false; errBox.textContent = '⚠️ ' + tk.error; }
    else { errBox.hidden = true; errBox.textContent = ''; }

    // Champs connexion
    const uInp = $('tkUsername');
    if (!isEditing(uInp)) uInp.value = tk.username || st.settings.username || '';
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
    if (st.winner) {
      winnerEl.innerHTML = `🏆 Dernier gagnant : <b>@${esc(st.winner.nickname)}</b> (+${st.winner.points} pts)`;
    } else if (revealed) {
      winnerEl.textContent = '💡 Réponse révélée (sans gagnant).';
    } else {
      winnerEl.textContent = cur ? 'Aucun gagnant pour ce logo…' : '';
    }

    const btnPause = $('btnPause');
    btnPause.disabled = !cur || st.phase !== 'playing';
    btnPause.textContent = paused ? '▶ Reprendre' : '⏸ Pause';
    $('btnReveal').disabled = !cur || revealed;

    // Réglages
    const settings = st.settings || {};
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

    renderBoards(st);
    renderCustomLogos(st);
    syncSoundsUI(st);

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
    const p = (Number(c.progressBase) || 0) + elapsed / dur + (Number(c.boost) || 0);
    return Math.max(0, Math.min(1, p));
  }

  function computeBlock(p) {
    if (!state) return 1;
    if (state.phase === 'revealed' || p >= 0.999) return 1;
    const start = Math.max(8, Number(state.clock && state.clock.startPixel) || 40);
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
      else if (p >= 0.999) { pillText = 'Logo révélé'; pillCls = 'revealed'; }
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
    } else if (state.phase === 'playing' && p >= 0.999 && state.nextAt) {
      text = 'Logo révélé • suivant dans ' + Math.max(0, Math.ceil((state.nextAt - now) / 1000)) + ' s';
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

  // ── Connexion WebSocket ───────────────────────────────────────────────────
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

  function connectWS() {
    if (isFileMode) return; // fichier ouvert directement : pas de serveur, la bannière explique quoi faire
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    awaitingState = true;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try { ws = new WebSocket(`${proto}://${location.host}/ws?role=control`); }
    catch { ws = null; scheduleReconnect(); scheduleHealthCheck(); return; }

    ws.onopen = () => {
      reconnectDelay = 800;
    };
    ws.onmessage = (msg) => {
      let data;
      try { data = JSON.parse(msg.data); } catch { return; }
      if (data.type === 'state') {
        awaitingState = false;
        if (connWarnTimer) { clearTimeout(connWarnTimer); connWarnTimer = null; }
        if (healthTimer) { clearTimeout(healthTimer); healthTimer = null; }
        applyState(data);
      }
    };
    ws.onclose = () => {
      ws = null;
      // Coupure normale sur Vercel (300 s max) : on se reconnecte sans alarmer ;
      // le statut ne passe en erreur que si aucun état n'arrive après 2,5 s.
      if (!connWarnTimer) {
        connWarnTimer = setTimeout(() => {
          connWarnTimer = null;
          if (!awaitingState) return;
          const pill = $('statusPill');
          pill.classList.remove('on', 'warn'); pill.classList.add('err');
          $('statusText').textContent = 'Serveur déconnecté — reconnexion…';
        }, 2500);
      }
      scheduleReconnect();
      scheduleHealthCheck();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }
  connectWS();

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
      if (res.correct) toast(`Bonne réponse ! +${res.points} pts 🎉`, 'ok');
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
})();
