/* Devine le Logo — TikTok Live Cloud (tableau de bord) */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'dtl_cloud_token';
  const VOLUME_KEY = 'dtl_cloud_sb_volume';

  const STATUS_LABEL = {
    idle: 'En attente',
    starting: 'Démarrage…',
    live: 'EN DIRECT',
    reconnecting: 'Reconnexion…',
    stopping: 'Arrêt…',
    error: 'Erreur',
  };
  const MODE_LABEL = { single: 'Vidéo unique', loop: 'Boucle', playlist: 'Playlist' };
  const SESSION_LABEL = {
    starting: 'Démarrage', live: 'En direct', reconnecting: 'Reconnexion', stopping: 'Arrêt',
    ended: 'Terminée', error: 'Erreur', interrupted: 'Interrompue',
  };
  const REASON_LABEL = {
    user: 'Arrêt manuel', finished: 'Fin de la source', error: 'Erreur',
    max_restarts: "Trop d'échecs", server_restart: 'Redémarrage serveur', server_shutdown: 'Arrêt du serveur',
  };
  const EVENT_TYPE_LABEL = {
    system: 'Système', stream: 'Live', config: 'Config', videos: 'Vidéos', soundboard: 'Sons', engine: 'Moteur',
  };
  const LIVE_STATUSES = ['starting', 'live', 'reconnecting', 'stopping'];

  function safeSessionGet(k) { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } }
  function safeSessionSet(k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch { /* ignore */ } }
  function safeLocalGet(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }
  function safeLocalSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

  const state = {
    snapshot: null,
    token: safeSessionGet(TOKEN_KEY),
    refreshing: false,
    connError: false,
    unreachable: 0,
    ws: null,
    wsConnected: false,
    wsRetry: 0,
    wsTimer: null,
    authGateOpen: false,
    unavailable: false,
    settingsDirty: false,
    configNameDirty: false,
    playlistEdit: [],
    videosSig: '',
    soundsSig: '',
    sessionsSig: '',
    eventsSig: '',
    singleSig: '',
    resolutionSig: '',
    playlistAddSig: '',
    playlistListSig: '',
    lastSnapshotAt: 0,
    elapsed: null,
    busyAction: '',
    upload: { video: false, sound: false },
    previewAudio: null,
    previewSoundId: '',
    modalOnClose: null,
  };

  // ── Formatage / échappement ──────────────────────────────────────────────
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function humanBytes(bytes) {
    let v = Number(bytes) || 0;
    if (v < 1024) return Math.round(v) + ' o';
    const units = ['Ko', 'Mo', 'Go', 'To'];
    let i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }
  function fmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m < 60) return m + ' min' + (r ? ' ' + String(r).padStart(2, '0') + ' s' : '');
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return h + ' h ' + String(rm).padStart(2, '0') + ' min';
  }
  function fmtDurationShort(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
  }
  function fmtUptime(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + ' j ' + h + ' h ' + m + ' min';
    if (h > 0) return h + ' h ' + m + ' min';
    return m + ' min ' + (sec % 60) + ' s';
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    try { return new Date(ts).toLocaleTimeString('fr-FR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch { return new Date(ts).toTimeString().slice(0, 8); }
  }
  function fmtDateTime(ts) {
    if (!ts) return '—';
    try {
      const d = new Date(ts);
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      return dd + '/' + mm + ' ' + fmtTime(ts);
    } catch { return '—'; }
  }
  function shortFfmpeg(version) {
    const v = String(version || '');
    const m = /version\s+(\S+)/i.exec(v);
    return m ? 'v' + m[1].replace(/^n?[0-9.]+-?/, (x) => x) : (v ? v.slice(0, 28) : 'Installé');
  }
  function setText(id, text) {
    const el = $(id);
    if (el && el.textContent !== String(text)) el.textContent = String(text);
  }
  function setClass(el, cls) { if (el && el.className !== cls) el.className = cls; }
  function setSelectValue(id, val) {
    const el = $(id);
    const want = val == null ? '' : String(val);
    if (!el) return;
    const has = Array.from(el.options).some((o) => o.value === want);
    if (has) { if (el.value !== want) el.value = want; }
  }
  function makeBtn(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (cls || 'secondary');
    b.textContent = label;
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  }

  // ── Toasts ───────────────────────────────────────────────────────────────
  function toast(message, type) {
    const wrap = $('toasts');
    if (!wrap) return;
    while (wrap.children.length >= 4) wrap.removeChild(wrap.firstChild);
    const el = document.createElement('div');
    el.className = 'cl-toast' + (type ? ' ' + type : '');
    el.textContent = String(message || '');
    el.setAttribute('role', 'status');
    const remove = () => {
      if (!el.parentNode) return;
      el.classList.add('leaving');
      setTimeout(() => { try { el.parentNode && el.parentNode.removeChild(el); } catch { /* ignore */ } }, 220);
    };
    el.addEventListener('click', remove);
    wrap.appendChild(el);
    setTimeout(remove, type === 'err' ? 7000 : 4600);
  }

  // ── API ──────────────────────────────────────────────────────────────────
  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (state.token) headers['x-cloud-token'] = state.token;
    let payload;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers,
        body: payload,
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      const err = new Error('Serveur injoignable : vérifie ta connexion.');
      err.network = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.status === 401) {
      showAuthGate('');
      const err = new Error((data && data.error) || 'Authentification requise.');
      err.code = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || ('Erreur serveur (' + res.status + ').'));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ── Rendu : connexion / en-tête ──────────────────────────────────────────
  function renderConnection() {
    const pill = $('wsPill');
    const txt = $('wsPillText');
    if (!pill) return;
    pill.classList.remove('on', 'warn', 'err', 'live');
    if (state.connError) {
      pill.classList.add('err');
      setText('wsPillText', 'Serveur injoignable');
      return;
    }
    if (!state.lastSnapshotAt) { setText('wsPillText', 'Connexion au serveur…'); return; }
    if (state.wsConnected) {
      pill.classList.add('on');
      setText('wsPillText', 'Serveur connecté · temps réel');
    } else {
      pill.classList.add('warn');
      setText('wsPillText', 'Connecté · synchronisation auto');
    }
  }

  function renderHeader(s) {
    const e = s.engine || {};
    const st = e.status || 'idle';
    const pill = $('livePill');
    pill.classList.remove('live', 'warn', 'err', 'on');
    let text = 'LIVE hors ligne';
    if (e.live === true) { pill.classList.add('live'); text = 'LIVE EN DIRECT'; }
    else if (st === 'starting') { pill.classList.add('warn'); text = 'LIVE · démarrage'; }
    else if (st === 'reconnecting') { pill.classList.add('warn'); text = 'LIVE · reconnexion'; }
    else if (st === 'stopping') { pill.classList.add('warn'); text = 'LIVE · arrêt'; }
    else if (st === 'error') { pill.classList.add('err'); text = 'LIVE en erreur'; }
    setText('livePillText', text);
    $('btnLogout').hidden = !s.authRequired;
  }

  // ── Rendu : serveur ──────────────────────────────────────────────────────
  function setMetric(prefix, percent, valText, subText) {
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    const card = $(prefix);
    const bar = $(prefix + 'Bar');
    const val = $(prefix + 'Val');
    const sub = $(prefix + 'Sub');
    if (bar) {
      bar.style.width = pct.toFixed(1) + '%';
      const cls = pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok';
      if (bar.className !== cls) bar.className = cls;
    }
    if (val) val.textContent = valText;
    if (sub) sub.textContent = subText;
    if (card) card.title = subText || '';
  }
  function setCheck(id, mode, title) {
    const el = $(id);
    if (!el) return;
    setClass(el, 'cl-check' + (mode ? ' ' + mode : ''));
    if (title) el.title = title;
  }

  function renderServer(s) {
    const srv = s.server || {};
    const ff = srv.ffmpeg || {};
    const fp = srv.ffprobe || {};
    const oracle = srv.oracle || {};
    const disk = srv.disk || null;
    const mem = srv.memory || {};

    setText('srvHost', (srv.hostname || '—') + (srv.arch ? ' · ' + srv.arch : ''));
    setText('srvOs', (srv.platform || '—') + (srv.osRelease ? ' ' + srv.osRelease : ''));
    setText('srvNode', srv.nodeVersion || '—');
    const ffEl = $('srvFfmpeg');
    ffEl.textContent = ff.available ? shortFfmpeg(ff.version) : 'Introuvable';
    ffEl.title = ff.version || '';
    setText('srvRegion', oracle.region || (oracle.configured ? 'Configurée' : 'Non définie'));
    setText('srvUptime', fmtUptime(srv.uptimeSec));

    const allOk = !!(ff.available && fp.available);
    const badge = $('serverBadge');
    badge.className = 'cl-badge ' + (allOk ? 'ok' : 'err');
    badge.textContent = allOk ? 'En ligne' : 'Dégradé';

    setMetric('mCpu', srv.cpuPercent, Math.round(srv.cpuPercent || 0) + ' %', (srv.cpuCores || '?') + ' cœurs · ' + (srv.cpuModel || 'CPU inconnu'));
    setMetric('mRam', mem.percent, Math.round(mem.percent || 0) + ' %', (mem.usedLabel || '—') + ' / ' + (mem.totalLabel || '—') + ' utilisés');
    if (disk) setMetric('mDisk', disk.percent, Math.round(disk.percent || 0) + ' %', (disk.usedLabel || '—') + ' / ' + (disk.totalLabel || '—') + ' · ' + (disk.freeLabel || '—') + ' libres');
    else setMetric('mDisk', 0, '—', 'Stockage indisponible');

    setCheck('chkFfmpeg', ff.available ? 'ok' : 'bad', ff.version || (ff.available ? '' : 'FFmpeg introuvable'));
    setCheck('chkFfprobe', fp.available ? 'ok' : 'bad', fp.version || (fp.available ? '' : 'ffprobe introuvable'));
    if (disk && disk.percent >= 92) setCheck('chkStorage', 'warn', 'Stockage presque plein');
    else setCheck('chkStorage', disk ? 'ok' : 'warn', disk ? disk.percent + ' % utilisés' : 'Stockage indisponible');
    const e = s.engine || {};
    setCheck('chkEngine', e.status === 'error' ? 'bad' : 'ok', 'Moteur ' + (STATUS_LABEL[e.status] || e.status || ''));
    setCheck('chkNetwork', 'ok', 'Serveur joignable');
  }

  // ── Rendu : contrôle du LIVE ─────────────────────────────────────────────
  function setBtnState(pair, opts) {
    for (const id of pair) {
      const b = $(id);
      if (!b) continue;
      b.disabled = !!opts.disabled;
      b.classList.toggle('is-busy', !!opts.busy && !!opts.showSpinner);
      if (opts.title !== undefined) b.title = opts.title;
    }
  }

  let lastLiveThumbSrc = '';
  function renderEngine(s) {
    const e = s.engine || {};
    const st = e.status || 'idle';
    const live = e.live === true;
    const busy = LIVE_STATUSES.includes(st);
    const cfg = s.config || {};

    setClass($('liveCard'), 'cl-card cl-live-card is-' + st);

    const badge = $('engineBadge');
    const badgeCls = live ? 'live' : st === 'error' ? 'err' : (st === 'starting' || st === 'reconnecting' || st === 'stopping') ? 'warn' : '';
    badge.className = 'cl-badge' + (badgeCls ? ' ' + badgeCls : '');
    badge.textContent = live ? 'EN DIRECT' : (STATUS_LABEL[st] || st);

    let title = STATUS_LABEL[st] || st;
    let sub = '';
    if (st === 'idle') sub = "Aucune diffusion en cours. Configure TikTok et lance le LIVE.";
    else if (st === 'starting') sub = "FFmpeg démarre et attend la confirmation d'envoi vers TikTok : le LIVE n'est pas encore en direct.";
    else if (st === 'live') sub = "Flux RTMP confirmé : FFmpeg encode et envoie les images et le son vers TikTok.";
    else if (st === 'reconnecting') {
      const remain = e.reconnectAt ? Math.max(0, Math.ceil((e.reconnectAt - s.now) / 1000)) : null;
      sub = "Flux interrompu" + (e.lastError ? " : " + e.lastError + " · " : ". ") + "Nouvelle tentative " + (remain != null ? "dans " + remain + " s" : "automatique") + " (échec " + (e.consecutiveFailures || 0) + "/" + (e.maxConsecutiveRestarts || 10) + ").";
    }
    else if (st === 'stopping') sub = "FFmpeg termine proprement la session en cours.";
    else if (st === 'error') sub = e.lastError || "Le LIVE s'est arrêté sur une erreur.";
    setText('liveStateTitle', title);
    setText('liveStateSub', sub);

    setText('liveConfirmNote', live
      ? "Flux confirmé par FFmpeg : les images et le son sont envoyés à TikTok en direct."
      : "Le badge « EN DIRECT » n'apparaît que lorsque FFmpeg confirme l'envoi des images vers TikTok.");

    // Source en cours
    const showCurrent = !!(e.meta && busy);
    $('liveCurrent').hidden = !showCurrent;
    if (showCurrent) {
      const meta = e.meta;
      setText('liveSource', meta.sourceLabel || '—');
      const parts = [];
      if (MODE_LABEL[meta.mode]) parts.push(MODE_LABEL[meta.mode]);
      if (meta.resolution) parts.push(meta.resolution);
      if (meta.fps) parts.push(meta.fps + ' i/s');
      if (meta.bitrateKbps) parts.push(meta.bitrateKbps + ' kbps');
      if (meta.transition === 'fade') parts.push('fondu');
      setText('liveMeta', parts.join(' · ') || '—');
      const active = e.activeSession || null;
      let firstId = '';
      if (active && active.source) {
        if (Array.isArray(active.source.videoIds) && active.source.videoIds.length) firstId = active.source.videoIds[0];
      }
      if (!firstId && s.settings && s.settings.mode !== 'playlist' && s.settings.singleVideoId) firstId = s.settings.singleVideoId;
      if (!firstId && Array.isArray(s.playlistIds) && s.playlistIds.length) firstId = s.playlistIds[0];
      const video = firstId ? (s.videos || []).find((v) => v.id === firstId) : null;
      const img = $('liveThumb');
      const fb = $('liveThumbFallback');
      if (video && video.thumbFilename) {
        const src = '/api/cloud/videos/' + encodeURIComponent(video.id) + '/thumb?v=' + encodeURIComponent(video.updatedAt || 0);
        if (lastLiveThumbSrc !== src) {
          lastLiveThumbSrc = src;
          img.src = src;
        }
        img.hidden = false;
        fb.hidden = true;
      } else {
        if (lastLiveThumbSrc) { lastLiveThumbSrc = ''; img.removeAttribute('src'); }
        img.hidden = true;
        fb.hidden = false;
      }
    }

    // Statistiques
    const pr = e.progress || {};
    setText('liveFrames', Number(pr.frame || 0).toLocaleString('fr-FR'));
    setText('liveFps', pr.fps ? Number(pr.fps).toFixed(1).replace('.', ',') : '—');
    setText('liveBitrate', pr.bitrateKbps ? Math.round(pr.bitrateKbps) + ' kbps' : '—');
    setText('liveSize', humanBytes(pr.sizeBytes || 0));
    setText('liveRestarts', String(e.restarts || 0));
    setText('liveSounds', String(e.activeSounds || 0));

    // Boutons
    const actionBusy = state.busyAction;
    const startDisabled = busy || !!actionBusy;
    const restartDisabled = !busy || st === 'stopping' || !!actionBusy;
    const stopDisabled = !busy || st === 'stopping' || !!actionBusy;
    let startTitle = '';
    if (!cfg.hasRtmpUrl || !cfg.hasStreamKey) startTitle = "Complete d'abord la configuration TikTok (URL RTMP + clé de stream).";
    else if (!(s.videos || []).some((v) => v.status === 'ready')) startTitle = "Importe d'abord au moins une vidéo prête.";
    setBtnState(['btnStart', 'btnStart2'], { disabled: startDisabled, busy: actionBusy === 'start', showSpinner: true, title: startTitle });
    setBtnState(['btnRestart', 'btnRestart2'], { disabled: restartDisabled, busy: actionBusy === 'restart', showSpinner: true, title: '' });
    setBtnState(['btnStop', 'btnStop2'], { disabled: stopDisabled, busy: actionBusy === 'stop', showSpinner: true, title: '' });

    // Erreur
    const errBox = $('liveError');
    const errText = String(e.lastError || '');
    errBox.hidden = !errText;
    if (errText) errBox.textContent = 'Dernière erreur : ' + errText;

    // Détails processus
    setText('livePid', e.pid ? '#' + e.pid : '—');
    setText('liveSession', e.sessionId || '—');
    const confirmedAt = (e.activeSession && e.activeSession.confirmedAt) || e.confirmedAt || null;
    setText('liveConfirmed', confirmedAt ? fmtTime(confirmedAt) : '—');

    // Ancre du chronomètre
    if (busy && (e.startedAt || e.liveSince)) {
      state.elapsed = { anchorMs: e.startedAt || e.liveSince, serverNow: s.now || Date.now(), receivedAt: Date.now() };
    } else {
      state.elapsed = null;
    }
    renderElapsed();

    // Alerte globale
    const alert = $('globalAlert');
    let alertMsg = '';
    let alertType = 'warn';
    if (!(s.server && s.server.ffmpeg && s.server.ffmpeg.available)) {
      alertMsg = "FFmpeg est introuvable sur le serveur : la diffusion est impossible. Installe ffmpeg (apt) ou configure FFMPEG_PATH.";
      alertType = 'err';
    } else if (!(s.server && s.server.ffprobe && s.server.ffprobe.available)) {
      alertMsg = "ffprobe est introuvable sur le serveur : l'import de vidéos et de sons est impossible.";
      alertType = 'err';
    } else if (s.server.disk && s.server.disk.percent >= 92) {
      alertMsg = 'Stockage presque plein (' + Math.round(s.server.disk.percent) + ' % utilisés) : supprime des vidéos ou des sons pour éviter une interruption.';
    } else if (st === 'error' && errText) {
      alertMsg = "Le LIVE s'est arrêté sur une erreur : " + errText;
      alertType = 'err';
    }
    alert.hidden = !alertMsg;
    if (alertMsg) {
      alert.className = 'cl-alert' + (alertType === 'err' ? ' err' : '');
      alert.textContent = alertMsg;
    }
  }

  function renderElapsed() {
    const el = $('liveElapsed');
    if (!el) return;
    const a = state.elapsed;
    if (!a) { if (el.textContent !== '00:00:00') el.textContent = '00:00:00'; return; }
    const ms = (a.serverNow - a.anchorMs) + (Date.now() - a.receivedAt);
    el.textContent = fmtClock(Math.max(0, ms / 1000));
  }

  // ── Rendu : configuration TikTok ─────────────────────────────────────────
  function setSecretChip(id, ok, label, okText, koText) {
    const el = $(id);
    if (!el) return;
    setClass(el, 'cl-secret-chip ' + (ok ? 'ok' : 'warn'));
    el.innerHTML = '<i></i> ' + esc(label) + ' · ' + esc(ok ? okText : koText);
  }
  function renderConfig(s) {
    const cfg = s.config || {};
    const ready = !!(cfg.hasRtmpUrl && cfg.hasStreamKey);
    const badge = $('tikTokBadge');
    badge.className = 'cl-badge ' + (ready ? 'ok' : (cfg.hasRtmpUrl || cfg.hasStreamKey ? 'warn' : ''));
    badge.textContent = ready ? 'Prête pour le LIVE' : (cfg.hasRtmpUrl || cfg.hasStreamKey ? 'Incomplète' : 'Non configurée');
    setSecretChip('chipRtmp', !!cfg.hasRtmpUrl, 'URL RTMP', 'configurée', 'manquante');
    setSecretChip('chipKey', !!cfg.hasStreamKey, 'Clé de stream', 'configurée', 'manquante');
    setText('cfgUpdated', cfg.updatedAt ? 'Mise à jour le ' + fmtDateTime(cfg.updatedAt) : 'Aucun secret enregistré');
    const nameInput = $('cfgStreamName');
    if (!state.configNameDirty && document.activeElement !== nameInput) {
      const want = cfg.streamName || '';
      if (nameInput.value !== want) nameInput.value = want;
    }
  }

  // ── Rendu : réglages de diffusion ────────────────────────────────────────
  function fillResolutions(options) {
    const list = (options && Array.isArray(options.resolutions)) ? options.resolutions : [];
    if (!list.length) return;
    const sig = JSON.stringify(list.map((r) => [r.value, r.label]));
    if (sig === state.resolutionSig) return;
    state.resolutionSig = sig;
    const sel = $('setResolution');
    const prev = sel.value;
    sel.innerHTML = list.map((r) => '<option value="' + esc(r.value) + '">' + esc(r.label) + '</option>').join('');
    if (prev) setSelectValue('setResolution', prev);
  }

  function updateSingleSelect(readyVideos, selected) {
    const sel = $('setSingleVideo');
    if (!sel) return;
    const sig = JSON.stringify(readyVideos.map((v) => [v.id, v.name]));
    if (sig !== state.singleSig) {
      state.singleSig = sig;
      const prev = sel.value;
      let html = '<option value="">— Choisir une vidéo —</option>';
      html += readyVideos.map((v) => '<option value="' + esc(v.id) + '">' + esc(v.name) + ' (' + esc(fmtDuration(v.duration)) + ')</option>').join('');
      if (!readyVideos.length) html = '<option value="">Aucune vidéo prête — importe une vidéo</option>';
      sel.innerHTML = html;
      const wantPrev = selected !== undefined ? selected : prev;
      if (wantPrev && readyVideos.some((v) => v.id === wantPrev)) sel.value = wantPrev;
    }
    const want = selected || '';
    if (want && !Array.from(sel.options).some((o) => o.value === want)) {
      const o = document.createElement('option');
      o.value = want;
      o.textContent = 'Vidéo indisponible (' + want + ')';
      sel.appendChild(o);
    }
    if (sel.value !== want) {
      const has = Array.from(sel.options).some((o) => o.value === want);
      sel.value = has ? want : '';
    }
  }

  function updatePlaylistEditor(s) {
    const videos = s.videos || [];
    const ready = videos.filter((v) => v.status === 'ready');
    const byId = new Map(videos.map((v) => [v.id, v]));
    const addSel = $('playlistAddSelect');
    const available = ready.filter((v) => !state.playlistEdit.includes(v.id));
    const addSig = JSON.stringify(available.map((v) => [v.id, v.name]));
    if (addSig !== state.playlistAddSig) {
      state.playlistAddSig = addSig;
      const prev = addSel.value;
      if (available.length) {
        addSel.innerHTML = '<option value="">Ajouter une vidéo…</option>' + available.map((v) => '<option value="' + esc(v.id) + '">' + esc(v.name) + '</option>').join('');
        if (prev && available.some((v) => v.id === prev)) addSel.value = prev;
      } else {
        addSel.innerHTML = '<option value="">Aucune vidéo disponible</option>';
      }
    }
    $('btnPlaylistAdd').disabled = available.length === 0;

    const listSig = JSON.stringify([
      state.playlistEdit.map((id) => {
        const v = byId.get(id);
        return [id, v ? v.name : '', v ? (v.status || '') : 'missing', v ? (v.thumbFilename || '') : ''];
      }),
      videos.map((v) => [v.id, v.status, v.updatedAt ? 1 : 0]).join('|'),
    ]);
    if (listSig === state.playlistListSig) return;
    state.playlistListSig = listSig;
    const list = $('playlistList');
    const empty = $('playlistEmpty');
    if (!state.playlistEdit.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    list.innerHTML = state.playlistEdit.map((id, i) => {
      const v = byId.get(id);
      const missing = !v || v.status !== 'ready';
      const name = v ? v.name : 'Vidéo introuvable (' + id + ')';
      const thumb = v && v.thumbFilename
        ? '<img class="cl-pl-thumb" loading="lazy" src="/api/cloud/videos/' + encodeURIComponent(id) + '/thumb?v=' + encodeURIComponent(v.updatedAt || 0) + '" alt="" />'
        : '<span class="cl-pl-thumb ph">🎬</span>';
      const dur = v && v.duration ? fmtDurationShort(v.duration) : '—';
      return '<li>'
        + thumb
        + '<span class="cl-pl-name">' + esc(name) + (missing ? ' <span class="cl-tag err">indisponible</span>' : '') + '</span>'
        + '<span class="cl-pl-dur">' + esc(dur) + '</span>'
        + '<span class="cl-pl-actions">'
        + '<button class="cl-pl-btn" type="button" data-pl-action="up" data-id="' + esc(id) + '" title="Monter"' + (i === 0 ? ' disabled' : '') + '>▲</button>'
        + '<button class="cl-pl-btn" type="button" data-pl-action="down" data-id="' + esc(id) + '" title="Descendre"' + (i === state.playlistEdit.length - 1 ? ' disabled' : '') + '>▼</button>'
        + '<button class="cl-pl-btn danger" type="button" data-pl-action="remove" data-id="' + esc(id) + '" title="Retirer de la playlist">✕</button>'
        + '</span>'
        + '</li>';
    }).join('');
  }

  function updateModeUI() {
    const mode = $('setMode').value;
    const transition = $('setTransition').value;
    $('singleVideoWrap').hidden = mode === 'playlist';
    $('playlistWrap').hidden = mode !== 'playlist';
    $('setPlaylistLoop').disabled = transition === 'fade';
    setText('transitionHint', transition === 'fade'
      ? "Le fondu enchaîné n'est pas compatible avec la boucle : la playlist sera jouée une seule fois."
      : "Le fondu enchaîné n'est pas compatible avec la lecture en boucle.");
  }

  function updateSaveNote(s) {
    const note = $('settingsSaveNote');
    if (!note) return;
    const liveBusy = LIVE_STATUSES.includes(s.engine && s.engine.status);
    if (state.settingsDirty && liveBusy) {
      note.textContent = 'Modifications non enregistrées — le LIVE tourne : un redémarrage sera nécessaire pour les appliquer.';
      note.classList.add('warn');
    } else if (state.settingsDirty) {
      note.textContent = 'Modifications non enregistrées.';
      note.classList.add('warn');
    } else if (liveBusy) {
      note.textContent = 'LIVE en cours : les changements enregistrés seront appliqués au prochain redémarrage.';
      note.classList.remove('warn');
    } else {
      note.textContent = 'Réglages enregistrés sur le serveur Oracle.';
      note.classList.remove('warn');
    }
  }

  function renderSettings(s) {
    const st = s.settings || {};
    fillResolutions(s.options);
    const ready = (s.videos || []).filter((v) => v.status === 'ready');

    if (!state.settingsDirty) {
      state.playlistEdit = Array.isArray(s.playlistIds) ? s.playlistIds.slice() : [];
      setSelectValue('setMode', st.mode || 'single');
      setSelectValue('setResolution', st.resolution || '720x1280');
      setSelectValue('setFps', st.fps || 30);
      setSelectValue('setCodec', st.videoCodec || 'libx264');
      setSelectValue('setPreset', st.preset || 'veryfast');
      setSelectValue('setAudioBitrate', st.audioBitrateKbps || 128);
      setSelectValue('setTransition', st.transition === 'fade' ? 'fade' : 'cut');
      const br = Math.max(500, Math.min(8000, Number(st.bitrateKbps) || 2500));
      if ($('setBitrate').value !== String(br)) $('setBitrate').value = String(br);
      setText('bitrateVal', br + ' kbps');
      $('setPlaylistLoop').checked = st.playlistLoop !== false;
      $('setAutoRestart').checked = st.autoRestart !== false;
      $('setAutoStart').checked = st.autoStart === true;
    }

    const selectedId = state.settingsDirty ? $('setSingleVideo').value : (st.singleVideoId || '');
    updateSingleSelect(ready, selectedId);
    updatePlaylistEditor(s);
    updateModeUI();
    updateSaveNote(s);
  }

  // ── Rendu : bibliothèque vidéos ──────────────────────────────────────────
  function renderVideos(s) {
    const videos = s.videos || [];
    const cfg = s.settings || {};
    const savedPl = Array.isArray(s.playlistIds) ? s.playlistIds : [];
    const sig = JSON.stringify(videos.map((v) => [
      v.id, v.name, v.status, Math.round(Number(v.progress) || 0), v.duration, v.size,
      v.width, v.height, v.fps, v.thumbFilename || '', v.error || '', v.updatedAt || 0,
      savedPl.includes(v.id) ? 1 : 0, cfg.singleVideoId === v.id ? 1 : 0,
    ]));
    setText('videosCount', String(videos.length));
    const limit = s.server && s.server.limits ? s.server.limits.maxVideoMb : null;
    setText('videosLimitHint', limit ? 'Max ' + limit + ' Mo par vidéo' : '');
    if (sig === state.videosSig) return;
    state.videosSig = sig;
    const list = $('videosList');
    $('videosEmpty').hidden = videos.length > 0;
    if (!videos.length) { list.innerHTML = ''; return; }
    list.innerHTML = videos.map((v) => {
      const ready = v.status === 'ready';
      const tags = [];
      if (ready && cfg.singleVideoId === v.id) tags.push('<span class="cl-tag pink">Vidéo sélectionnée</span>');
      if (ready && savedPl.includes(v.id)) tags.push('<span class="cl-tag info">Dans la playlist</span>');
      let statusHtml = '';
      if (v.status === 'processing') {
        const pct = Math.max(0, Math.min(100, Math.round(Number(v.progress) || 0)));
        tags.push('<span class="cl-tag warn">Traitement ' + pct + ' %</span>');
        statusHtml = '<div class="cl-progress"><i style="width:' + pct + '%"></i></div>';
      } else if (v.status === 'error') {
        tags.push('<span class="cl-tag err">Échec du traitement</span>');
        statusHtml = '<div class="cl-item-err">' + esc(v.error || 'Erreur inconnue') + '</div>';
      } else {
        tags.push('<span class="cl-tag ok">Prête</span>');
      }
      const meta = [];
      if (ready) {
        meta.push(fmtDuration(v.duration));
        meta.push(v.width + ' × ' + v.height);
        meta.push(humanBytes(v.size));
        meta.push(Math.round(Number(v.fps) || 30) + ' i/s');
      } else {
        meta.push('Fichier ' + humanBytes(v.size || 0));
      }
      const thumb = v.thumbFilename
        ? '<img loading="lazy" src="/api/cloud/videos/' + encodeURIComponent(v.id) + '/thumb?v=' + encodeURIComponent(v.updatedAt || 0) + '" alt="" />'
        : '';
      const actions = [];
      if (ready) actions.push('<button class="btn secondary" type="button" data-video-action="preview" data-id="' + esc(v.id) + '">▶ Aperçu</button>');
      if (v.status !== 'processing') actions.push('<button class="btn ghost" type="button" data-video-action="rename" data-id="' + esc(v.id) + '">✏ Renommer</button>');
      actions.push('<button class="btn danger" type="button" data-video-action="delete" data-id="' + esc(v.id) + '">🗑 Supprimer</button>');
      return '<div class="cl-video-row">'
        + '<div class="cl-video-thumb"><span>🎬</span>' + thumb + '</div>'
        + '<div class="cl-video-info">'
        + '<div class="cl-item-title">' + esc(v.name) + ' ' + tags.join('') + '</div>'
        + '<div class="cl-item-meta">' + esc(meta.join(' · ')) + '</div>'
        + statusHtml
        + '</div>'
        + '<div class="cl-item-actions">' + actions.join('') + '</div>'
        + '</div>';
    }).join('');
  }

  // ── Rendu : soundboard ───────────────────────────────────────────────────
  function renderSounds(s) {
    const sounds = s.sounds || [];
    const live = !!(s.engine && s.engine.live === true);
    const sig = JSON.stringify([
      live, state.previewSoundId,
      sounds.map((x) => [x.id, x.name, x.status, Math.round(Number(x.progress) || 0), x.duration, x.size, x.error || '']),
    ]);
    setText('soundsCount', String(sounds.length));
    if (sig === state.soundsSig) return;
    state.soundsSig = sig;
    const list = $('soundsList');
    $('soundsEmpty').hidden = sounds.length > 0;
    if (!sounds.length) { list.innerHTML = ''; return; }
    list.innerHTML = sounds.map((x) => {
      const ready = x.status === 'ready';
      const playing = state.previewSoundId === x.id;
      let statusTag = '<span class="cl-tag ok">Prêt</span>';
      let errHtml = '';
      if (x.status === 'processing') statusTag = '<span class="cl-tag warn">Décodage ' + Math.round(Number(x.progress) || 0) + ' %</span>';
      else if (x.status === 'error') {
        statusTag = '<span class="cl-tag err">Échec</span>';
        errHtml = '<div class="cl-item-err">' + esc(x.error || 'Erreur inconnue') + '</div>';
      }
      const meta = ready ? fmtDuration(x.duration) + ' · ' + humanBytes(x.size) : 'Fichier ' + humanBytes(x.size || 0);
      const actions = [];
      if (ready) actions.push('<button class="btn secondary" type="button" data-sound-action="preview" data-id="' + esc(x.id) + '">' + (playing ? '⏹ Stop' : '▶ Écouter') + '</button>');
      if (ready) {
        const title = live ? 'Envoyer ce son dans le flux du LIVE' : "Disponible uniquement quand le LIVE est confirmé EN DIRECT";
        actions.push('<button class="btn primary" type="button" data-sound-action="play" data-id="' + esc(x.id) + '"' + (live ? '' : ' disabled') + ' title="' + esc(title) + '">📤 Envoyer dans le LIVE</button>');
      }
      if (x.status !== 'processing') actions.push('<button class="btn ghost" type="button" data-sound-action="rename" data-id="' + esc(x.id) + '">✏ Renommer</button>');
      actions.push('<button class="btn danger" type="button" data-sound-action="delete" data-id="' + esc(x.id) + '">🗑 Supprimer</button>');
      return '<div class="cl-sound-row' + (playing ? ' playing' : '') + '">'
        + '<div class="cl-sound-ico">' + (playing ? '🔊' : '🎵') + '</div>'
        + '<div class="cl-sound-body">'
        + '<div class="cl-item-title">' + esc(x.name) + ' ' + statusTag + '</div>'
        + '<div class="cl-item-meta">' + esc(meta) + '</div>'
        + errHtml
        + '<div class="cl-item-actions">' + actions.join('') + '</div>'
        + '</div>'
        + '</div>';
    }).join('');
  }

  // ── Rendu : sessions / journal / infrastructure ─────────────────────────
  function renderSessions(s) {
    const sessions = s.sessions || [];
    setText('sessionsBadge', sessions.length + (sessions.length > 1 ? ' sessions' : ' session'));
    const sig = JSON.stringify(sessions.map((x) => [
      x.id, x.status, x.stopReason || '', x.durationSec, x.restarts, x.frames, x.endedAt || 0,
      x.lastError || '', (x.source && x.source.label) || '', x.mode || '',
    ]));
    if (sig === state.sessionsSig) return;
    state.sessionsSig = sig;
    const wrap = $('sessionsCard').querySelector('.cl-table-wrap');
    const empty = $('sessionsEmpty');
    const body = $('sessionsBody');
    empty.hidden = sessions.length > 0;
    wrap.style.display = sessions.length ? '' : 'none';
    if (!sessions.length) { body.innerHTML = ''; return; }
    body.innerHTML = sessions.map((x) => {
      const label = (x.source && x.source.label) || ((x.source && x.source.names) || []).join(', ') || '—';
      const stCls = x.status === 'live' ? 'live' : x.status === 'ended' ? 'ok' : (x.status === 'error' || x.status === 'interrupted') ? 'err' : 'warn';
      const reason = REASON_LABEL[x.stopReason] || x.stopReason || '';
      const subs = [];
      if (reason) subs.push('<span class="cl-td-sub">' + esc(reason) + '</span>');
      if (x.lastError) subs.push('<span class="cl-td-sub err">' + esc(x.lastError) + '</span>');
      return '<tr>'
        + '<td class="cl-td-strong">' + esc(fmtDateTime(x.startedAt)) + '</td>'
        + '<td class="cl-td-src">' + esc(label) + '<span class="cl-td-sub">' + esc(MODE_LABEL[x.mode] || x.mode || '—') + ' · ' + Number(x.frames || 0).toLocaleString('fr-FR') + ' images</span></td>'
        + '<td>' + esc(fmtDuration(x.durationSec)) + '</td>'
        + '<td>' + esc(String(x.restarts || 0)) + '</td>'
        + '<td><span class="cl-badge ' + stCls + '">' + esc(SESSION_LABEL[x.status] || x.status) + '</span>' + subs.join('') + '</td>'
        + '</tr>';
    }).join('');
  }

  function renderEvents(s) {
    const events = s.events || [];
    setText('eventsBadge', events.length + (events.length > 1 ? ' événements' : ' événement'));
    const sig = events.length ? (events[0].id + ':' + events.length + ':' + events[events.length - 1].id) : '0';
    if (sig === state.eventsSig) return;
    state.eventsSig = sig;
    $('eventsEmpty').hidden = events.length > 0;
    $('eventsList').innerHTML = events.map((ev) => (
      '<div class="cl-event lvl-' + esc(ev.level || 'info') + '">'
      + '<span class="cl-event-time">' + esc(fmtTime(ev.ts)) + '</span>'
      + '<span class="cl-event-type">' + esc(EVENT_TYPE_LABEL[ev.type] || ev.type || '') + '</span>'
      + '<span class="cl-event-msg">' + esc(ev.message || '') + '</span>'
      + '</div>'
    )).join('');
  }

  function renderInfra(s) {
    const srv = s.server || {};
    const oracle = srv.oracle || {};
    const limits = srv.limits || {};
    const runtime = srv.runtime || {};
    setText('infraHost', oracle.configured ? oracle.host : ((srv.hostname || '—') + ' (OCI_HOST non défini)'));
    setText('infraContainer', runtime.container ? 'Docker (conteneur)' : 'Processus Node.js (systemd / local)');
    setText('infraMaxVideo', limits.maxVideoMb ? limits.maxVideoMb + ' Mo' : '—');
    setText('infraMaxSound', limits.maxSoundMb ? limits.maxSoundMb + ' Mo' : '—');
    setText('infraMaxRestarts', String(((s.engine || {}).maxConsecutiveRestarts) || 10));
    const badge = $('infraBadge');
    badge.className = 'cl-badge ' + (oracle.configured ? 'ok' : 'warn');
    badge.textContent = oracle.configured ? 'Oracle Cloud configuré' : 'Hôte non configuré';
  }

  function renderAll() {
    const s = state.snapshot;
    if (!s) return;
    renderConnection();
    renderHeader(s);
    renderServer(s);
    renderEngine(s);
    renderConfig(s);
    renderSettings(s);
    renderVideos(s);
    renderSounds(s);
    renderSessions(s);
    renderEvents(s);
    renderInfra(s);
  }

  function applySnapshot(snap) {
    if (!snap) return;
    if (snap.available === false) { showUnavailable(snap.error); return; }
    if (state.unavailable) return;
    if (!state.authGateOpen) { state.connError = false; state.unreachable = 0; }
    state.snapshot = snap;
    state.lastSnapshotAt = Date.now();
    renderAll();
  }

  // ── Modale générique ─────────────────────────────────────────────────────
  function openModal(opts) {
    const modal = $('modal');
    if (!modal.hidden) closeModal(true);
    $('modalTitle').textContent = opts.title || '';
    const bodyEl = $('modalBody');
    bodyEl.innerHTML = '';
    if (typeof opts.body === 'string') bodyEl.innerHTML = opts.body;
    else if (opts.body) bodyEl.appendChild(opts.body);
    const footEl = $('modalFoot');
    footEl.innerHTML = '';
    for (const btn of (opts.foot || [])) footEl.appendChild(btn);
    modal.querySelector('.cl-modal-card').classList.toggle('wide', !!opts.wide);
    modal.hidden = false;
    state.modalOnClose = opts.onClose || null;
    document.body.style.overflow = 'hidden';
    const focusEl = modal.querySelector('input, .cl-modal-foot .btn.primary, .cl-modal-foot .btn');
    if (focusEl) setTimeout(() => { try { focusEl.focus(); } catch { /* ignore */ } }, 30);
  }
  function closeModal(silent) {
    const modal = $('modal');
    if (!modal || modal.hidden) return;
    const fn = state.modalOnClose;
    state.modalOnClose = null;
    modal.hidden = true;
    $('modalBody').innerHTML = '';
    $('modalFoot').innerHTML = '';
    document.body.style.overflow = '';
    if (!silent && typeof fn === 'function') { try { fn(); } catch { /* ignore */ } }
  }

  function confirmModal(opts) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => { if (settled) return; settled = true; resolve(val); };
      const cancelBtn = makeBtn('Annuler', 'secondary', () => { finish(false); closeModal(true); });
      const okBtn = makeBtn(opts.confirmLabel || 'Confirmer', opts.danger ? 'danger solid' : 'primary', () => { finish(true); closeModal(true); });
      openModal({
        title: opts.title || 'Confirmation',
        body: '<p>' + esc(opts.message || '') + '</p>',
        foot: [cancelBtn, okBtn],
        onClose: () => finish(false),
      });
    });
  }

  function openRenameModal(opts) {
    const wrap = document.createElement('div');
    wrap.innerHTML = '<div class="cl-field"><label for="renameInput">Nouveau nom</label>'
      + '<input id="renameInput" class="cl-modal-input" type="text" maxlength="80" spellcheck="false" autocomplete="off" /></div>'
      + '<div class="cl-modal-err" id="renameErr" hidden></div>';
    const input = wrap.querySelector('#renameInput');
    const errEl = wrap.querySelector('#renameErr');
    input.value = opts.current || '';
    const cancelBtn = makeBtn('Annuler', 'secondary', () => closeModal());
    const saveBtn = makeBtn('Enregistrer', 'primary', async () => {
      const val = input.value.trim();
      if (!val) { errEl.textContent = 'Le nom ne peut pas être vide.'; errEl.hidden = false; input.focus(); return; }
      errEl.hidden = true;
      saveBtn.disabled = true;
      saveBtn.classList.add('is-busy');
      try {
        await opts.onSave(val);
        closeModal();
      } catch (err) {
        if (err && err.code === 401) return;
        errEl.textContent = (err && err.message) || 'Erreur inconnue.';
        errEl.hidden = false;
        saveBtn.disabled = false;
        saveBtn.classList.remove('is-busy');
      }
    });
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); saveBtn.click(); } });
    openModal({ title: opts.title, body: wrap, foot: [cancelBtn, saveBtn] });
  }

  function openVideoPreview(video) {
    const id = encodeURIComponent(video.id);
    const v = encodeURIComponent(video.updatedAt || 0);
    const src = '/api/cloud/videos/' + id + '/file?v=' + v;
    const poster = video.thumbFilename ? ' poster="/api/cloud/videos/' + id + '/thumb?v=' + v + '"' : '';
    const wrap = document.createElement('div');
    wrap.innerHTML = '<video class="cl-preview-player" id="previewPlayer" controls autoplay playsinline preload="metadata"' + poster + ' src="' + src + '"></video>'
      + '<div class="cl-preview-meta">'
      + '<span class="cl-tag info">' + esc(fmtDuration(video.duration)) + '</span>'
      + '<span class="cl-tag">' + esc(video.width + ' × ' + video.height) + '</span>'
      + '<span class="cl-tag">' + esc(Math.round(Number(video.fps) || 30) + ' i/s') + '</span>'
      + '<span class="cl-tag">' + esc(humanBytes(video.size)) + '</span>'
      + '<span class="cl-tag ok">H.264 / AAC</span>'
      + '</div>'
      + '<div class="cl-hint" style="text-align:center;margin-top:10px">Vidéo normalisée stockée sur le serveur Oracle. La diffusion la ré-encode en direct à la résolution choisie dans « Diffusion &amp; encodage ».</div>';
    openModal({
      title: 'Aperçu — ' + video.name,
      body: wrap,
      wide: true,
      foot: [makeBtn('Fermer', 'secondary', () => closeModal())],
      onClose: () => {
        const player = document.getElementById('previewPlayer');
        if (player) {
          try { player.pause(); player.removeAttribute('src'); player.load(); } catch { /* ignore */ }
        }
      },
    });
  }

  // ── Actions : contrôle du LIVE ──────────────────────────────────────────
  function precheckStart() {
    const s = state.snapshot;
    if (!s) { toast('Serveur non connecté.', 'err'); return false; }
    if (state.settingsDirty) {
      toast("Enregistre d'abord tes réglages de diffusion.", 'warn');
      $('settingsCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return false;
    }
    if ($('cfgRtmpUrl').value.trim() || $('cfgStreamKey').value.trim()) {
      toast("Enregistre ou efface les champs TikTok en attente avant de démarrer le LIVE.", 'warn');
      $('configCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return false;
    }
    const cfg = s.config || {};
    if (!cfg.hasRtmpUrl || !cfg.hasStreamKey) {
      toast("Configuration TikTok incomplète : renseigne l'URL RTMP et la clé de stream.", 'warn');
      $('configCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return false;
    }
    if (!(s.videos || []).some((v) => v.status === 'ready')) {
      toast("Aucune vidéo prête : importe une vidéo avant de démarrer le LIVE.", 'warn');
      $('videosCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return false;
    }
    return true;
  }

  async function streamAction(action) {
    if (state.busyAction) return;
    const s = state.snapshot;
    if (!s) { toast('Serveur non connecté.', 'err'); return; }
    const st = (s.engine && s.engine.status) || 'idle';
    const busy = LIVE_STATUSES.includes(st);
    if (action === 'start' && busy) return;
    if ((action === 'restart' || action === 'stop') && (!busy || st === 'stopping')) return;
    if (action === 'start' && !precheckStart()) return;
    if (action === 'stop') {
      const ok = await confirmModal({
        title: 'Arrêter le LIVE ?',
        message: s.engine && s.engine.live === true
          ? 'Le flux vers TikTok sera coupé immédiatement et la session en cours sera terminée.'
          : 'La diffusion en cours va être arrêtée.',
        confirmLabel: 'Arrêter le LIVE',
        danger: true,
      });
      if (!ok) return;
    }
    state.busyAction = action;
    renderEngine(state.snapshot);
    try {
      const data = await api('/api/cloud/stream/' + action, { method: 'POST', body: {} });
      if (data && data.snapshot) applySnapshot(data.snapshot);
      if (action === 'start') toast('Démarrage lancé : en attente de confirmation du flux vers TikTok…', 'info');
      else if (action === 'stop') toast(data && data.alreadyStopped ? 'Aucun LIVE en cours.' : 'LIVE arrêté.', 'ok');
      else toast('Redémarrage du LIVE lancé : nouvelle confirmation en attente…', 'info');
    } catch (err) {
      if (err.code !== 401) toast(err.message || 'Action impossible.', 'err');
    } finally {
      state.busyAction = '';
      if (state.snapshot) renderEngine(state.snapshot);
    }
  }

  // ── Actions : configuration TikTok ──────────────────────────────────────
  async function saveConfig(ev) {
    ev.preventDefault();
    const btn = $('btnSaveConfig');
    const note = $('configSaveNote');
    const payload = { streamName: $('cfgStreamName').value.trim() };
    const rtmp = $('cfgRtmpUrl').value.trim();
    const key = $('cfgStreamKey').value.trim();
    if (rtmp) payload.rtmpUrl = rtmp;
    if (key) payload.streamKey = key;
    btn.disabled = true;
    btn.classList.add('is-busy');
    note.classList.remove('warn');
    note.textContent = '';
    try {
      const data = await api('/api/cloud/config', { method: 'PATCH', body: payload });
      $('cfgRtmpUrl').value = '';
      $('cfgStreamKey').value = '';
      state.configNameDirty = false;
      if (data && data.snapshot) applySnapshot(data.snapshot);
      else if (data && data.config) { state.snapshot = Object.assign({}, state.snapshot, { config: data.config }); if (state.snapshot) renderConfig(state.snapshot); }
      const changed = Array.isArray(data && data.changed) ? data.changed : [];
      if (changed.length) toast('Configuration enregistrée : ' + changed.join(', ') + '.', data.restartRequired ? 'warn' : 'ok');
      else toast('Aucune modification de configuration.', 'info');
      if (data && data.restartRequired) toast('Le LIVE est en cours : redémarre-le pour utiliser la nouvelle configuration.', 'warn');
      note.textContent = 'Enregistrée ✓';
    } catch (err) {
      if (err.code === 401) return;
      note.textContent = 'Échec : ' + (err.message || 'erreur inconnue');
      note.classList.add('warn');
      toast(err.message || "Impossible d'enregistrer la configuration.", 'err');
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  async function clearConfigSecret(which) {
    const isRtmp = which === 'rtmp';
    const ok = await confirmModal({
      title: isRtmp ? "Effacer l'URL RTMP" : 'Effacer la clé de stream',
      message: isRtmp
        ? "L'URL RTMP enregistrée sur le serveur sera supprimée. Le LIVE ne pourra plus démarrer tant qu'une nouvelle URL n'est pas enregistrée."
        : "La clé de stream enregistrée sur le serveur sera supprimée. Le LIVE ne pourra plus démarrer tant qu'une nouvelle clé n'est pas enregistrée.",
      confirmLabel: 'Effacer',
      danger: true,
    });
    if (!ok) return;
    try {
      const data = await api('/api/cloud/config', { method: 'PATCH', body: isRtmp ? { clearRtmpUrl: true } : { clearStreamKey: true } });
      if (data && data.snapshot) applySnapshot(data.snapshot);
      toast(isRtmp ? 'URL RTMP effacée.' : 'Clé de stream effacée.', 'ok');
    } catch (err) {
      if (err.code !== 401) toast(err.message || 'Suppression impossible.', 'err');
    }
  }

  // ── Actions : réglages de diffusion ─────────────────────────────────────
  function markSettingsDirty() {
    state.settingsDirty = true;
    if (state.snapshot) updateSaveNote(state.snapshot);
  }
  function onSettingsEdited(ev) {
    const t = ev.target;
    if (t && t.id === 'setBitrate') setText('bitrateVal', t.value + ' kbps');
    if (t && t.id === 'setTransition' && t.value === 'fade') $('setPlaylistLoop').checked = false;
    state.settingsDirty = true;
    updateModeUI();
    if (state.snapshot) updateSaveNote(state.snapshot);
  }
  function onPlaylistAdd() {
    if (!state.snapshot) return;
    const id = $('playlistAddSelect').value;
    if (!id) { toast('Choisis une vidéo à ajouter à la playlist.', 'warn'); return; }
    if (state.playlistEdit.includes(id)) return;
    state.playlistEdit.push(id);
    markSettingsDirty();
    renderSettings(state.snapshot);
  }
  function onPlaylistListClick(ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-pl-action]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const action = btn.getAttribute('data-pl-action');
    const idx = state.playlistEdit.indexOf(id);
    if (idx < 0) return;
    if (action === 'up' && idx > 0) {
      const tmp = state.playlistEdit[idx - 1];
      state.playlistEdit[idx - 1] = state.playlistEdit[idx];
      state.playlistEdit[idx] = tmp;
    } else if (action === 'down' && idx < state.playlistEdit.length - 1) {
      const tmp = state.playlistEdit[idx + 1];
      state.playlistEdit[idx + 1] = state.playlistEdit[idx];
      state.playlistEdit[idx] = tmp;
    } else if (action === 'remove') {
      state.playlistEdit.splice(idx, 1);
    } else {
      return;
    }
    markSettingsDirty();
    if (state.snapshot) renderSettings(state.snapshot);
  }

  async function saveSettings(ev) {
    ev.preventDefault();
    const btn = $('btnSaveSettings');
    const transition = $('setTransition').value;
    const payload = {
      mode: $('setMode').value,
      singleVideoId: $('setSingleVideo').value || '',
      transition,
      playlistLoop: transition !== 'fade' && $('setPlaylistLoop').checked,
      resolution: $('setResolution').value,
      fps: Number($('setFps').value),
      bitrateKbps: Number($('setBitrate').value),
      videoCodec: $('setCodec').value,
      preset: $('setPreset').value,
      audioBitrateKbps: Number($('setAudioBitrate').value),
      autoRestart: $('setAutoRestart').checked,
      autoStart: $('setAutoStart').checked,
    };
    if (payload.mode === 'playlist') payload.playlist = state.playlistEdit.slice();
    btn.disabled = true;
    btn.classList.add('is-busy');
    try {
      const data = await api('/api/cloud/settings', { method: 'PATCH', body: payload });
      state.settingsDirty = false;
      if (data && data.snapshot) applySnapshot(data.snapshot);
      if (data && data.restartRequired) toast('Réglages enregistrés. Redémarre le LIVE pour les appliquer.', 'warn');
      else toast('Réglages enregistrés.', 'ok');
    } catch (err) {
      if (err.code !== 401) toast(err.message || "Impossible d'enregistrer les réglages.", 'err');
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  // ── Actions : vidéos ────────────────────────────────────────────────────
  function onVideosListClick(ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-video-action]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const video = ((state.snapshot && state.snapshot.videos) || []).find((v) => v.id === id);
    if (!video) return;
    const action = btn.getAttribute('data-video-action');
    if (action === 'preview') openVideoPreview(video);
    else if (action === 'rename') {
      openRenameModal({
        title: 'Renommer la vidéo',
        current: video.name,
        onSave: async (name) => {
          const data = await api('/api/cloud/videos/' + encodeURIComponent(video.id), { method: 'PATCH', body: { name } });
          if (data && data.snapshot) applySnapshot(data.snapshot);
          toast('Vidéo renommée.', 'ok');
        },
      });
    } else if (action === 'delete') deleteVideoFlow(video);
  }
  async function deleteVideoFlow(video) {
    const ok = await confirmModal({
      title: 'Supprimer la vidéo',
      message: 'Supprimer définitivement « ' + video.name + ' » du serveur Oracle ? Le fichier et sa miniature seront effacés.',
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    try {
      const data = await api('/api/cloud/videos/' + encodeURIComponent(video.id), { method: 'DELETE' });
      if (data && data.snapshot) applySnapshot(data.snapshot);
      toast('Vidéo supprimée.', 'ok');
    } catch (err) {
      if (err.code !== 401) toast(err.message || 'Suppression impossible.', 'err');
    }
  }

  // ── Actions : soundboard ────────────────────────────────────────────────
  function stopPreview() {
    if (state.previewAudio) { try { state.previewAudio.pause(); } catch { /* ignore */ } }
    state.previewAudio = null;
    state.previewSoundId = '';
  }
  function togglePreview(id) {
    if (state.previewSoundId === id) {
      stopPreview();
      if (state.snapshot) renderSounds(state.snapshot);
      return;
    }
    stopPreview();
    const audio = new Audio('/api/cloud/sounds/' + encodeURIComponent(id) + '/file?v=' + Date.now());
    audio.volume = Math.min(1, Math.max(0, parseFloat($('sbVolume').value) || 0.9));
    state.previewAudio = audio;
    state.previewSoundId = id;
    const cleanup = () => {
      if (state.previewAudio !== audio) return;
      stopPreview();
      if (state.snapshot) renderSounds(state.snapshot);
    };
    audio.addEventListener('ended', cleanup);
    audio.addEventListener('error', () => {
      if (state.previewAudio !== audio) return;
      cleanup();
      toast('Lecture impossible : fichier audio indisponible.', 'err');
    });
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {
      if (state.previewAudio !== audio) return;
      cleanup();
      toast('Lecture impossible (lecture bloquée par le navigateur).', 'err');
    });
    if (state.snapshot) renderSounds(state.snapshot);
  }
  async function playSoundFlow(sound, btn) {
    const snap = state.snapshot;
    if (!snap || !snap.engine || snap.engine.live !== true) {
      toast("Le LIVE n'est pas confirmé en direct : impossible d'envoyer un son.", 'warn');
      return;
    }
    const vol = Math.max(0, Math.min(1.2, parseFloat($('sbVolume').value) || 0.9));
    if (btn) btn.disabled = true;
    try {
      const data = await api('/api/cloud/soundboard/' + encodeURIComponent(sound.id) + '/play', { method: 'POST', body: { volume: vol } });
      if (data && data.snapshot) applySnapshot(data.snapshot);
      toast('Son envoyé dans le LIVE : ' + sound.name, 'ok');
    } catch (err) {
      if (btn) btn.disabled = false;
      if (err.code !== 401) toast(err.message || 'Envoi impossible.', 'err');
    }
  }
  function onSoundsListClick(ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-sound-action]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const sound = ((state.snapshot && state.snapshot.sounds) || []).find((x) => x.id === id);
    if (!sound) return;
    const action = btn.getAttribute('data-sound-action');
    if (action === 'preview') togglePreview(sound.id);
    else if (action === 'play') playSoundFlow(sound, btn);
    else if (action === 'rename') {
      openRenameModal({
        title: 'Renommer le son',
        current: sound.name,
        onSave: async (name) => {
          const data = await api('/api/cloud/sounds/' + encodeURIComponent(sound.id), { method: 'PATCH', body: { name } });
          if (data && data.snapshot) applySnapshot(data.snapshot);
          toast('Son renommé.', 'ok');
        },
      });
    } else if (action === 'delete') deleteSoundFlow(sound);
  }
  async function deleteSoundFlow(sound) {
    const ok = await confirmModal({
      title: 'Supprimer le son',
      message: 'Supprimer définitivement « ' + sound.name + ' » du serveur Oracle ?',
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    if (state.previewSoundId === sound.id) stopPreview();
    try {
      const data = await api('/api/cloud/sounds/' + encodeURIComponent(sound.id), { method: 'DELETE' });
      if (data && data.snapshot) applySnapshot(data.snapshot);
      toast('Son supprimé.', 'ok');
    } catch (err) {
      if (err.code !== 401) toast(err.message || 'Suppression impossible.', 'err');
    }
  }
  function initVolume() {
    const slider = $('sbVolume');
    const saved = parseFloat(safeLocalGet(VOLUME_KEY));
    if (Number.isFinite(saved)) slider.value = String(Math.max(0, Math.min(1.2, saved)));
    const sync = () => {
      const v = Math.max(0, Math.min(1.2, parseFloat(slider.value) || 0.9));
      setText('sbVolumeVal', Math.round(v * 100) + ' %');
      return v;
    };
    sync();
    slider.addEventListener('input', () => {
      const v = sync();
      safeLocalSet(VOLUME_KEY, slider.value);
      if (state.previewAudio) { try { state.previewAudio.volume = Math.min(1, v); } catch { /* ignore */ } }
    });
  }

  // ── Uploads ─────────────────────────────────────────────────────────────
  function uploadWithProgress(url, field, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      if (state.token) xhr.setRequestHeader('x-cloud-token', state.token);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) { try { onProgress(e.loaded / e.total); } catch { /* ignore */ } }
      };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch { data = null; }
        if (xhr.status === 401) {
          const err = new Error((data && data.error) || 'Authentification requise.');
          err.code = 401;
          reject(err);
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
        else reject(new Error((data && data.error) || ('Erreur serveur (' + xhr.status + ').')));
      };
      xhr.onerror = () => reject(new Error('Échec du transfert vers le serveur Oracle : vérifie la connexion.'));
      xhr.ontimeout = () => reject(new Error("Délai d'envoi dépassé."));
      xhr.onabort = () => reject(new Error('Import annulé.'));
      const form = new FormData();
      form.append(field, file, file.name);
      xhr.send(form);
    });
  }

  function runUpload(kind, file) {
    const isVideo = kind === 'video';
    const url = isVideo ? '/api/cloud/videos' : '/api/cloud/sounds';
    const field = isVideo ? 'video' : 'audio';
    const prefix = isVideo ? 'video' : 'sound';
    const limitMb = isVideo
      ? (((state.snapshot || {}).server || {}).limits || {}).maxVideoMb || 1024
      : (((state.snapshot || {}).server || {}).limits || {}).maxSoundMb || 25;
    if (file.size > limitMb * 1024 * 1024) {
      toast('Fichier trop volumineux : ' + limitMb + ' Mo maximum.', 'err');
      return;
    }
    state.upload[kind] = true;
    const box = $(prefix + 'UploadBox');
    const nameEl = $(prefix + 'UploadName');
    const pctEl = $(prefix + 'UploadPct');
    const barEl = $(prefix + 'UploadBar');
    const hintEl = $(prefix + 'UploadHint');
    box.hidden = false;
    nameEl.textContent = file.name + ' · ' + humanBytes(file.size);
    pctEl.textContent = '0 %';
    barEl.style.width = '0%';
    hintEl.textContent = 'Envoi vers le serveur Oracle…';
    uploadWithProgress(url, field, file, (ratio) => {
      const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
      pctEl.textContent = pct + ' %';
      barEl.style.width = pct + '%';
      if (ratio >= 1) hintEl.textContent = 'Transfert terminé : le serveur analyse le fichier…';
    }).then((data) => {
      if (data && data.snapshot) applySnapshot(data.snapshot);
      toast(isVideo
        ? 'Import vidéo lancé : conversion en cours sur le serveur Oracle…'
        : 'Import son lancé : décodage en cours sur le serveur Oracle…', 'ok');
    }).catch((err) => {
      if (err && err.code === 401) { showAuthGate(''); return; }
      toast('Import impossible : ' + ((err && err.message) || 'erreur inconnue'), 'err');
    }).finally(() => {
      state.upload[kind] = false;
      box.hidden = true;
    });
  }

  function onVideoSelected(ev) {
    const input = ev.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (state.upload.video) { toast('Un import vidéo est déjà en cours.', 'warn'); return; }
    runUpload('video', file);
  }
  function onSoundSelected(ev) {
    const input = ev.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (state.upload.sound) { toast('Un import de son est déjà en cours.', 'warn'); return; }
    runUpload('sound', file);
  }

  // ── Indisponible / authentification ─────────────────────────────────────
  function showUnavailable(msg) {
    state.unavailable = true;
    disconnectWs();
    $('dashboard').hidden = true;
    $('unavailableBox').hidden = false;
    if (msg) setText('unavailableMsg', msg);
  }

  function showAuthGate(message) {
    const wasOpen = state.authGateOpen;
    state.authGateOpen = true;
    disconnectWs();
    if (!$('modal').hidden) closeModal(true);
    stopPreview();
    state.token = '';
    safeSessionSet(TOKEN_KEY, '');
    $('authGate').hidden = false;
    const err = $('authError');
    const msg = String(message || '');
    if (msg && !/requise/i.test(msg)) { err.textContent = msg; err.hidden = false; }
    else err.hidden = true;
    document.body.style.overflow = 'hidden';
    $('authSubmit').disabled = false;
    $('authSubmit').classList.remove('is-busy');
    if (!wasOpen) setTimeout(() => { try { $('authToken').focus(); } catch { /* ignore */ } }, 40);
    renderConnection();
  }
  function hideAuthGate() {
    state.authGateOpen = false;
    $('authGate').hidden = true;
    $('authToken').value = '';
    $('authError').hidden = true;
    document.body.style.overflow = '';
  }
  async function submitAuth(ev) {
    ev.preventDefault();
    const input = $('authToken');
    const token = input.value.trim();
    const err = $('authError');
    if (!token) { err.textContent = 'Saisis le jeton administrateur.'; err.hidden = false; input.focus(); return; }
    const btn = $('authSubmit');
    btn.disabled = true;
    btn.classList.add('is-busy');
    try {
      const res = await fetch('/api/cloud/auth', {
        method: 'POST',
        headers: { 'x-cloud-token': token },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) {
        err.textContent = res.status === 401 ? 'Jeton administrateur incorrect.' : ((data && data.error) || ('Erreur ' + res.status + '.'));
        err.hidden = false;
        input.focus();
        try { input.select(); } catch { /* ignore */ }
        return;
      }
      state.token = token;
      safeSessionSet(TOKEN_KEY, token);
      hideAuthGate();
      toast('Accès déverrouillé.', 'ok');
      await refreshStatus(true);
      if (!state.authGateOpen && state.snapshot) connectWs();
    } catch {
      err.textContent = 'Serveur injoignable : vérifie ta connexion.';
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }
  async function handleLogout() {
    try { await fetch('/api/cloud/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' }); } catch { /* ignore */ }
    state.snapshot = null;
    state.lastSnapshotAt = 0;
    safeSessionSet(TOKEN_KEY, '');
    showAuthGate('');
    toast('Session verrouillée.', 'info');
  }

  // ── WebSocket temps réel ────────────────────────────────────────────────
  function disconnectWs() {
    if (state.wsTimer) { clearTimeout(state.wsTimer); state.wsTimer = null; }
    const ws = state.ws;
    state.ws = null;
    state.wsConnected = false;
    if (ws) {
      try { ws.onopen = null; ws.onmessage = null; ws.onclose = null; ws.onerror = null; ws.close(); } catch { /* ignore */ }
    }
  }
  function scheduleWs() {
    if (state.wsTimer || state.authGateOpen || state.unavailable) return;
    const delay = Math.min(10000, 1000 * Math.pow(2, Math.min(3, state.wsRetry++)));
    state.wsTimer = setTimeout(() => {
      state.wsTimer = null;
      if (!state.authGateOpen && !state.unavailable && !state.ws) connectWs();
    }, delay);
  }
  function connectWs() {
    if (location.protocol === 'file:') return;
    if (state.ws || state.authGateOpen || state.unavailable) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = state.token ? '?token=' + encodeURIComponent(state.token) : '';
    let ws;
    try { ws = new WebSocket(proto + '//' + location.host + '/ws/cloud' + query); }
    catch { scheduleWs(); return; }
    state.ws = ws;
    ws.onopen = () => {
      if (state.ws !== ws) return;
      state.wsConnected = true;
      state.wsRetry = 0;
      renderConnection();
      refreshStatus(true);
    };
    ws.onmessage = (ev) => {
      if (state.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'cloud' && msg.snapshot) {
        state.wsConnected = true;
        applySnapshot(msg.snapshot);
        renderConnection();
      } else if (msg.type === 'error' && msg.code === 'AUTH_REQUIRED') {
        state.ws = null;
        state.wsConnected = false;
        try { ws.onclose = null; ws.onmessage = null; ws.close(); } catch { /* ignore */ }
        showAuthGate('');
      }
    };
    ws.onclose = (ev) => {
      if (state.ws !== ws) return;
      state.ws = null;
      state.wsConnected = false;
      renderConnection();
      if (ev && ev.code === 4401 && !state.authGateOpen) { showAuthGate(''); return; }
      scheduleWs();
    };
    ws.onerror = () => { /* onclose gère la reconnexion */ };
  }

  // ── Synchronisation HTTP (repli / démarrage) ────────────────────────────
  async function refreshStatus(silent) {
    if (state.refreshing || state.authGateOpen || state.unavailable) return;
    state.refreshing = true;
    try {
      const res = await fetch('/api/cloud/status', {
        headers: state.token ? { 'x-cloud-token': state.token } : {},
        credentials: 'same-origin',
        cache: 'no-store',
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (res.status === 401) { state.connError = false; state.unreachable = 0; showAuthGate(''); return; }
      if (!res.ok) throw new Error((data && data.error) || ('Erreur serveur (' + res.status + ').'));
      if (data && (data.available === false || data.ok === false)) {
        state.connError = false;
        showUnavailable((data && data.error) || '');
        return;
      }
      if (data && data.snapshot) {
        state.connError = false;
        state.unreachable = 0;
        applySnapshot(data.snapshot);
        renderConnection();
      }
    } catch (err) {
      state.unreachable += 1;
      state.connError = state.unreachable >= 2;
      if (!silent && state.unreachable >= 2) toast('Serveur injoignable : ' + ((err && err.message) || 'erreur réseau'), 'err');
      renderConnection();
    } finally {
      state.refreshing = false;
    }
  }

  // ── Liaisons & démarrage ────────────────────────────────────────────────
  function bindEvents() {
    const onStream = (action) => () => streamAction(action);
    $('btnStart').addEventListener('click', onStream('start'));
    $('btnStart2').addEventListener('click', onStream('start'));
    $('btnRestart').addEventListener('click', onStream('restart'));
    $('btnRestart2').addEventListener('click', onStream('restart'));
    $('btnStop').addEventListener('click', onStream('stop'));
    $('btnStop2').addEventListener('click', onStream('stop'));

    $('configForm').addEventListener('submit', saveConfig);
    $('btnClearRtmp').addEventListener('click', () => clearConfigSecret('rtmp'));
    $('btnClearKey').addEventListener('click', () => clearConfigSecret('key'));
    $('cfgStreamName').addEventListener('input', () => { state.configNameDirty = true; });
    for (const id of ['cfgRtmpUrl', 'cfgStreamKey', 'cfgStreamName']) {
      $(id).addEventListener('input', () => {
        const note = $('configSaveNote');
        note.textContent = '';
        note.classList.remove('warn');
      });
    }

    $('settingsForm').addEventListener('submit', saveSettings);
    $('settingsForm').addEventListener('input', onSettingsEdited);
    $('settingsForm').addEventListener('change', onSettingsEdited);
    $('btnPlaylistAdd').addEventListener('click', onPlaylistAdd);
    $('playlistList').addEventListener('click', onPlaylistListClick);

    $('videosList').addEventListener('click', onVideosListClick);
    $('soundsList').addEventListener('click', onSoundsListClick);
    $('videoInput').addEventListener('change', onVideoSelected);
    $('soundInput').addEventListener('change', onSoundSelected);
    // Images de miniature indisponibles : on retire l'image pour révéler le dégradé de secours.
    $('videosList').addEventListener('error', (ev) => {
      const img = ev.target;
      if (img && img.tagName === 'IMG') { try { img.remove(); } catch { /* ignore */ } }
    }, true);

    $('modalClose').addEventListener('click', () => closeModal());
    $('modal').addEventListener('click', (ev) => {
      if (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-close-modal')) closeModal();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (!$('modal').hidden) { closeModal(); return; }
      if (state.previewSoundId) { stopPreview(); if (state.snapshot) renderSounds(state.snapshot); }
    });

    $('authForm').addEventListener('submit', submitAuth);
    $('btnLogout').addEventListener('click', handleLogout);
  }

  function init() {
    // Jeton passé dans l'URL (/cloud?token=...) : on le mémorise pour la session,
    // on le retire immédiatement de la barre d'adresse (historique, referrer) et
    // le premier appel API pose le cookie HttpOnly côté serveur.
    try {
      const url = new URL(location.href);
      const token = (url.searchParams.get('token') || '').trim();
      if (token) {
        url.searchParams.delete('token');
        const clean = url.pathname + (url.searchParams.toString() ? '?' + url.searchParams.toString() : '') + url.hash;
        try { history.replaceState(null, '', clean); } catch { /* ignore */ }
        state.token = token;
        safeSessionSet(TOKEN_KEY, token);
      }
    } catch { /* URL invalide */ }
    bindEvents();
    initVolume();
    renderConnection();
    refreshStatus(false).then(() => {
      if (state.authGateOpen || state.unavailable) return;
      if (state.snapshot) connectWs();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !state.authGateOpen && !state.unavailable) refreshStatus(true);
    });
    setInterval(renderElapsed, 500);
    setInterval(() => {
      if (state.authGateOpen || state.unavailable) return;
      if (!state.lastSnapshotAt || !state.wsConnected || Date.now() - state.lastSnapshotAt > 5000) refreshStatus(true);
    }, 3000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
