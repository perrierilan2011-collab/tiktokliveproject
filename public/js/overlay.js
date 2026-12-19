/* Overlay LIVE — logique client */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const nf = new Intl.NumberFormat('fr-FR');

  const CAT_EMOJI = {
    'Streaming': '📺', 'TV': '📺', 'TV / Radio': '📻', 'Cinéma': '🎬', 'Divertissement': '✨',
    'Réseaux sociaux': '📱', 'Tech': '💻', 'Tech / Commerce': '💻', 'Gaming': '🎮', 'Jeux vidéo': '🎮',
    'Mode': '👕', 'Luxe': '💎', 'Beauté': '💄', 'Sport': '⚽', 'Auto': '🚗', 'Moto': '🏍️',
    'Transport': '✈️', 'Mobilité': '🚕', 'Voyage': '🧳', 'Food': '🍔', 'Boissons': '🥤',
    'Commerce': '🛒', 'Boutique': '🛍️', 'Énergie': '⚡', 'Banque': '💳', 'Espace': '🚀',
    'Internet': '🌐', 'Personnalisé': '⭐', 'Divers': '🎯',
  };

  const stage = $('stage');
  const canvas = $('logoScreen');
  const renderer = new window.PixelRenderer(canvas);
  const idleOverlay = $('idleOverlay');
  const pausedOverlay = $('pausedOverlay');
  const loadingOverlay = $('loadingOverlay');
  const logoCard = $('logoCard');
  const winnerBanner = $('winnerBanner');
  const progressFill = $('progressFill');
  const progressPct = $('progressPct');
  const progressLabel = $('progressLabel');
  const progressHint = $('progressHint');
  const subtitle = $('subtitle');
  const giftList = $('giftList');
  const giftEmpty = $('giftEmpty');
  const guessPanel = $('guessPanel');
  const guessList = $('guessList');
  const guessEmpty = $('guessEmpty');
  const chatList = $('chatList');
  const giftAlerts = $('giftAlerts');
  const screenFlash = $('screenFlash');
  const connBadge = $('connBadge');
  const bottom = $('bottom');
  const catBadge = $('catBadge');
  const musicPerk = $('musicPerk');
  const musicPickBanner = $('musicPickBanner');
  const musicNotice = $('musicNotice');
  const soundPill = $('soundPill');
  const soundPillText = $('soundPillText');
  const soundPillIco = $('soundPillIco');
  const musicNow = $('musicNow');
  const musicNowText = $('musicNowText');
  const musicNowBy = $('musicNowBy');
  const musicNowCover = $('musicNowCover');
  const musicNowIco = $('musicNowIco');
  const guessShowcase = $('guessShowcase');
  const gsList = $('gsList');
  const gsSub = $('gsSub');
  let showcaseTimer = null;
  let showcaseHideTimer = null;
  let nowCoverFailed = '';
  if (musicNowCover) {
    musicNowCover.addEventListener('error', () => {
      nowCoverFailed = musicNowCover.getAttribute('src') || '';
      musicNowCover.hidden = true;
      if (musicNowIco) musicNowIco.hidden = false;
    });
  }

  // ── Mise en page personnalisée + mode éditeur (iframe du studio) ──────────
  const EDITOR = new URLSearchParams(location.search).get('editor') === '1';
  // ?mute=1 : overlay silencieux (utile quand le son est capturé séparément via /audio).
  const MUTE_AUDIO = new URLSearchParams(location.search).get('mute') === '1';
  const BLOCK_DEFS = [
    { id: 'header', label: 'En-tête LIVE / manche' },
    { id: 'title', label: 'Titre du jeu' },
    { id: 'logo', label: 'Carte du logo' },
    { id: 'winner', label: 'Bandeau premier trouveur / réponse' },
    { id: 'progress', label: 'Barre de progression' },
    { id: 'nowPlaying', label: 'Musique en cours' },
    { id: 'giftBoard', label: 'Classement des cadeaux' },
    { id: 'guessBoard', label: 'Classement des devineurs' },
    { id: 'chat', label: 'Chat LIVE' },
  ];
  const DEFAULT_BLOCK = { x: 0, y: 0, scale: 1, visible: true };
  function defaultLayout() {
    const out = {};
    for (const def of BLOCK_DEFS) out[def.id] = { ...DEFAULT_BLOCK };
    return out;
  }
  function clampNum(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function normalizeLayout(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = {};
    for (const def of BLOCK_DEFS) {
      const b = src[def.id] && typeof src[def.id] === 'object' ? src[def.id] : {};
      out[def.id] = {
        x: Math.round(clampNum(b.x, -1080, 1080, 0)),
        y: Math.round(clampNum(b.y, -1920, 1920, 0)),
        scale: Math.round(clampNum(b.scale, 0.4, 2, 1) * 100) / 100,
        visible: b.visible == null ? true : !!b.visible,
      };
    }
    return out;
  }
  const cloneLayout = (l) => JSON.parse(JSON.stringify(l || {}));

  // Composition mémorisée dans le navigateur (localStorage) : si l'instance
  // Vercel redémarre avec les réglages par défaut, l'overlay réapplique sa
  // composition et la renvoie au serveur pour que le studio la retrouve aussi.
  const LAYOUT_STORE_KEY = 'dtl-layout-v1';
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
  function writeStoredLayout(nextLayout, savedAt, dirty) {
    try {
      localStorage.setItem(LAYOUT_STORE_KEY, JSON.stringify({
        layout: normalizeLayout(nextLayout),
        savedAt: Math.max(0, Math.round(Number(savedAt) || 0)),
        dirty: !!dirty,
      }));
    } catch { /* stockage indisponible : le serveur reste la source */ }
  }
  let layoutRestoreBusy = false;
  let layoutRestoreAttemptAt = 0;
  function restoreLayoutToServer(layoutToRestore) {
    if (location.protocol === 'file:') return;
    if (layoutRestoreBusy) return;
    if (Date.now() - layoutRestoreAttemptAt < 3000) return;
    layoutRestoreBusy = true;
    layoutRestoreAttemptAt = Date.now();
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dtl-role': 'overlay' },
      body: JSON.stringify({ layout: layoutToRestore, ...(lastSync ? { _sync: lastSync } : {}) }),
    }).then(r => (r.ok ? r.json() : null)).then(res => {
      if (res && res.sync) lastSync = res.sync;
      const s = res && res.settings;
      if (s && s.layout) {
        writeStoredLayout(normalizeLayout(s.layout), Math.max(0, Math.round(Number(s.layoutUpdatedAt) || 0)), false);
      }
    }).catch(() => { /* réessayera au prochain état */ })
      .finally(() => { layoutRestoreBusy = false; });
  }
  function reconcileLayout(incoming, serverAt) {
    const stored = readStoredLayout();
    const incomingSig = JSON.stringify(incoming);
    if (!stored) {
      writeStoredLayout(incoming, serverAt, false);
      return incoming;
    }
    const storedSig = JSON.stringify(stored.layout);
    if (storedSig === incomingSig) {
      if (!stored.dirty && serverAt > stored.savedAt) writeStoredLayout(incoming, serverAt, false);
      return incoming;
    }
    const localWins = stored.dirty || serverAt < stored.savedAt || (serverAt === 0 && stored.savedAt === 0);
    if (!localWins) {
      writeStoredLayout(incoming, serverAt, false);
      return incoming;
    }
    restoreLayoutToServer(stored.layout);
    return stored.layout;
  }

  let layout = defaultLayout();
  let layoutInitialized = false;
  let layoutFromParent = false;
  let editorDirty = false;
  let selectedBlock = null;
  let stageScale = 1;

  function postToParent(type, payload) {
    if (!EDITOR || window.parent === window) return;
    try { window.parent.postMessage({ type, ...(payload || {}) }, '*'); } catch { /* ignore */ }
  }

  function applyBlockSelection(id) {
    selectedBlock = EDITOR && id && layout[id] ? id : null;
    document.querySelectorAll('[data-block]').forEach(el => {
      el.classList.toggle('dtl-selected', !!selectedBlock && el.dataset.block === selectedBlock);
    });
  }

  function applyLayout(next) {
    layout = normalizeLayout(next);
    for (const def of BLOCK_DEFS) {
      const el = document.querySelector(`[data-block="${def.id}"]`);
      if (!el) continue;
      const b = layout[def.id];
      el.style.translate = `${b.x}px ${b.y}px`;
      el.style.scale = String(b.scale);
      el.classList.toggle('dtl-hidden', !b.visible);
    }
    if (EDITOR) {
      // En édition, les blocs masqués restent visibles (fantômes) et déplaçables.
      bottom.classList.remove('hide-gift', 'hide-guess', 'hide-chat');
    } else {
      bottom.classList.toggle('hide-gift', !layout.giftBoard.visible);
      bottom.classList.toggle('hide-guess', !layout.guessBoard.visible);
      bottom.classList.toggle('hide-chat', !layout.chat.visible);
    }
    applyBlockSelection(selectedBlock);
  }

  // Applique immédiatement la composition mémorisée localement (avant l'état serveur).
  if (!EDITOR) {
    const storedInit = readStoredLayout();
    if (storedInit) applyLayout(storedInit.layout);
  }

  if (EDITOR) {
    document.body.classList.add('editor-mode');
    const banner = document.createElement('div');
    banner.className = 'editor-banner';
    banner.textContent = 'Mode édition • Glisse les blocs';
    document.body.appendChild(banner);

    let drag = null;
    document.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      const el = e.target && e.target.closest ? e.target.closest('[data-block]') : null;
      if (!el) return;
      const id = el.dataset.block;
      if (!layout[id]) return;
      e.preventDefault();
      const wasDirty = editorDirty;
      editorDirty = true;
      const b = layout[id];
      drag = {
        id, el, pointerId: e.pointerId,
        startX: e.clientX, startY: e.clientY,
        origX: b.x, origY: b.y, moved: false, wasDirty,
      };
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      applyBlockSelection(id);
      postToParent('dtl-select', { id });
    });

    document.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const sc = stageScale || 1;
      const dx = (e.clientX - drag.startX) / sc;
      const dy = (e.clientY - drag.startY) / sc;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) drag.moved = true;
      const b = layout[drag.id];
      b.x = Math.round(clampNum(drag.origX + dx, -1080, 1080, 0));
      b.y = Math.round(clampNum(drag.origY + dy, -1920, 1920, 0));
      drag.el.style.translate = `${b.x}px ${b.y}px`;
      if (drag.moved) postToParent('dtl-layout-preview', { layout: cloneLayout(layout) });
    });

    const endDrag = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      try { d.el.releasePointerCapture(d.pointerId); } catch { /* ignore */ }
      if (d.moved) postToParent('dtl-layout-change', { layout: cloneLayout(layout), final: true });
      else editorDirty = d.wasDirty;
    };
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);

    window.addEventListener('message', (ev) => {
      if (ev.source !== window.parent) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'dtl-layout') {
        layoutFromParent = true;
        layoutInitialized = true;
        editorDirty = false;
        applyLayout(msg.layout);
      } else if (msg.type === 'dtl-select') {
        applyBlockSelection(msg.id);
      }
    });
    postToParent('dtl-editor-ready', {});
  }

  // ── Musique de fond (playlist) ────────────────────────────────────────────
  // Bloc « Musique en cours » : affiche le titre (et l'artiste) de la piste
  // active, ou un texte d'exemple dans l'éditeur de mise en page.
  let nowPlayingSig = 'init';
  function setNowPlayingCover(cover) {
    if (!musicNowCover) {
      if (musicNowIco) musicNowIco.hidden = false;
      return;
    }
    const url = String(cover || '').trim();
    if (/^https?:\/\//i.test(url) && url !== nowCoverFailed) {
      if (musicNowCover.getAttribute('src') !== url) musicNowCover.src = url;
      musicNowCover.hidden = false;
      if (musicNowIco) musicNowIco.hidden = true;
    } else {
      musicNowCover.hidden = true;
      musicNowCover.removeAttribute('src');
      if (musicNowIco) musicNowIco.hidden = false;
    }
  }
  function renderNowPlaying(now) {
    if (!musicNow) return;
    if (EDITOR) {
      musicNow.hidden = false;
      musicNow.dataset.nowActive = '1';
      musicNow.dataset.nowTitle = 'Titre de la musique';
      musicNow.dataset.nowArtist = 'Artiste';
      if (musicNowText) musicNowText.textContent = 'Titre de la musique — Artiste';
      if (musicNowBy) { musicNowBy.hidden = true; musicNowBy.textContent = ''; }
      setNowPlayingCover('');
      return;
    }
    const active = !!(now && now.active && now.title);
    const title = active ? String(now.title) : '';
    const artist = active ? String(now.artist || '') : '';
    const by = active ? String(now.requestedBy || '') : '';
    const cover = active ? String(now.cover || '') : '';
    const sig = active ? [title, artist, by, now.kind || '', now.state || '', cover].join('|') : '';
    if (sig === nowPlayingSig) return;
    nowPlayingSig = sig;
    if (!active) {
      musicNow.hidden = true;
      musicNow.dataset.nowActive = '0';
      musicNow.dataset.nowTitle = '';
      musicNow.dataset.nowArtist = '';
      musicNow.dataset.nowKind = '';
      musicNow.dataset.nowState = '';
      musicNow.dataset.nowBy = '';
      musicNow.dataset.nowCover = '';
      if (musicNowText) musicNowText.textContent = '';
      if (musicNowBy) { musicNowBy.hidden = true; musicNowBy.textContent = ''; }
      setNowPlayingCover('');
      return;
    }
    musicNow.hidden = false;
    musicNow.dataset.nowActive = '1';
    musicNow.dataset.nowTitle = title;
    musicNow.dataset.nowArtist = artist;
    musicNow.dataset.nowKind = now.kind || '';
    musicNow.dataset.nowState = now.state || '';
    musicNow.dataset.nowBy = by;
    musicNow.dataset.nowCover = cover;
    if (musicNowText) musicNowText.textContent = title + (artist ? ' — ' + artist : '');
    if (musicNowBy) {
      if (by) { musicNowBy.hidden = false; musicNowBy.textContent = '· choix de @' + by; }
      else { musicNowBy.hidden = true; musicNowBy.textContent = ''; }
    }
    setNowPlayingCover(cover);
  }
  renderNowPlaying(EDITOR ? null : { active: false });

  // Désactivée dans l'iframe d'édition du studio pour éviter un double son.
  const musicPlayer = (!EDITOR && !MUTE_AUDIO && window.LiveMusic)
    ? new window.LiveMusic.Player({
        container: $('musicLayer'),
        onNowPlaying: (now) => renderNowPlaying(now),
      })
    : null;
  // Choix de musique des viewers (cadeau >= seuil) : déduplication par id.
  const handledMusicRequests = new Set();
  let musicNoticeTimer = null;
  let musicPerkSig = '';

  function maybePlayMusicRequest(req) {
    if (!req || !req.id || !req.videoId || !musicPlayer) return false;
    const mcfg = state && state.settings && state.settings.music;
    if (mcfg && mcfg.enabled === false) return false;
    if (handledMusicRequests.has(req.id)) return false;
    handledMusicRequests.add(req.id);
    if (handledMusicRequests.size > 40) {
      const first = handledMusicRequests.values().next().value;
      if (first !== undefined) handledMusicRequests.delete(first);
    }
    const user = req.user || {};
    return musicPlayer.playRequest({
      id: req.id,
      videoId: req.videoId,
      title: req.title,
      author: req.author,
      requestedBy: user.nickname || user.uniqueId || '',
    });
  }

  function showMusicNotice(html, cls, ms) {
    if (!musicNotice) return;
    if (musicNoticeTimer) { clearTimeout(musicNoticeTimer); musicNoticeTimer = null; }
    musicNotice.className = 'music-notice' + (cls ? ' ' + cls : '');
    musicNotice.innerHTML = html;
    musicNotice.hidden = false;
    if (ms > 0) {
      musicNoticeTimer = setTimeout(() => {
        musicNoticeTimer = null;
        musicNotice.hidden = true;
        musicNotice.innerHTML = '';
      }, ms);
    }
  }

  function renderMusicPerk(st) {
    if (!musicPerk || !musicPickBanner) return;
    const s = st.settings || {};
    const music = s.music || {};
    const threshold = Math.max(0, Math.round(Number(music.requestDiamonds) || 0));
    const picks = Array.isArray(st.musicPicks) ? st.musicPicks.filter(p => p && Number(p.credits) > 0) : [];
    const perkOn = threshold > 0 && music.enabled !== false;
    const perkHtml = perkOn
      ? '🎁 <b>' + nf.format(threshold) + ' pièces</b> = <b>choisis la musique</b> dans ton prochain message 💬'
      : '';
    const top = perkOn ? (picks[0] || null) : null;
    let pickHtml = '';
    if (top) {
      const extra = picks.length > 1 ? ' (+' + (picks.length - 1) + ' autre' + (picks.length > 2 ? 's' : '') + ')' : '';
      pickHtml = '🎵 <b>@' + esc(top.nickname || top.uniqueId || 'viewer') + '</b> peut choisir la musique ! Écris le nom du titre dans le chat' + extra;
    }
    const sig = perkHtml + '|' + pickHtml;
    if (sig === musicPerkSig) return;
    musicPerkSig = sig;
    musicPerk.hidden = !perkHtml;
    musicPerk.innerHTML = perkHtml;
    musicPickBanner.hidden = !pickHtml;
    musicPickBanner.innerHTML = pickHtml;
  }

  // ── Annonce vocale de la réponse à la révélation ──────────────────────────
  let revealCelebratedKey = null;

  function speakReveal(answerName) {
    if (MUTE_AUDIO) return false;
    const name = String(answerName || '').trim();
    if (!name) return false;
    const settings = (state && state.settings) || {};
    const master = typeof settings.masterVolume === 'number' ? settings.masterVolume : 0.85;
    const voice = typeof settings.voiceVolume === 'number' ? settings.voiceVolume : 1;
    if (!(master > 0) || !(voice > 0)) return false;
    if (!window.LiveAudio || typeof window.LiveAudio.speak !== 'function') return false;
    const speakNow = () => {
      try { window.LiveAudio.speak(`La réponse était : ${name}.`); } catch { /* ignore */ }
    };
    // Laisse la fanfare de victoire démarrer, puis annonce clairement la réponse.
    try { setTimeout(speakNow, 550); } catch { speakNow(); }
    return true;
  }

  // Une seule célébration / annonce vocale par manche (même si l'état est
  // reçu plusieurs fois par polling ou WebSocket).
  function celebrateReveal(st, cur) {
    if (EDITOR || !cur) return;
    const key = (st.round || 0) + ':' + (cur.id || '');
    if (revealCelebratedKey === key) return;
    revealCelebratedKey = key;
    if (window.LiveAudio && !MUTE_AUDIO) {
      window.LiveAudio.unlock();
      if (st.sounds) window.LiveAudio.play('win', 0, st.sounds);
    }
    burstConfetti(170, { x: 540, y: 500, spread: 380 });
    speakReveal(cur.name);
  }

  let state = null;
  let lastSync = null;
  let lastStateRev = 0;
  let serverOffset = 0;
  let curKey = null;
  let loadSeq = 0;
  let imgReady = false;
  let chatLastId = null;
  let prevGiftDiamonds = new Map();
  let giftQueue = [];
  let alertBusy = false;
  let ws = null;
  // polling de secours (/api/state) : utilisé sur Vercel (pas de WebSocket) et
  // dès que la connexion WebSocket est coupée / silencieuse.
  let pollActive = false;
  let pollTimer = null;
  let lastStateAt = 0;
  // progression interpolée localement entre deux snapshots
  let liveBlock = 1;
  // déduplication des événements (alertes cadeaux / musique)
  let eventsInitialized = false;
  let lastEventSeq = 0;
  // reconnexion discrète (les WebSockets Vercel sont coupés toutes les 300 s)
  let reconnectDelay = 800;
  let reconnectTimer = null;
  let connWarnTimer = null;
  let healthTimer = null;
  let awaitingState = false;

  // ── Mise à l'échelle 1080x1920 ────────────────────────────────────────────
  // La mise à l'échelle utilise CSS zoom (re-layout et rastérisation du texte à
  // la taille réelle) au lieu d'un transform: scale() qui compositait l'image
  // puis la rééchantillonnait (source LIVE Studio floue). À 1080×1920, zoom = 1
  // et aucun transform n'est appliqué : rendu 1:1 parfaitement net.
  const SUPPORTS_ZOOM = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('zoom', '0.5');
  let qualityHint = null;
  let qualityHintTxt = null;

  function updateQualityHint(vw, vh) {
    if (EDITOR) return;
    // Alerte discrète si la source est plus petite que 1080×1920 (ex. le
    // 800×600 par défaut de TikTok LIVE Studio) : l'image serait agrandie donc floue.
    const small = (vw < 1060 || vh < 1880) && vw <= 1280;
    if (!small) {
      if (qualityHint) qualityHint.hidden = true;
      return;
    }
    if (!qualityHint) {
      qualityHint = document.createElement('div');
      qualityHint.id = 'qualityHint';
      qualityHint.className = 'quality-hint';
      qualityHintTxt = document.createElement('span');
      qualityHint.appendChild(qualityHintTxt);
      // Hors de la scène (non zoomée) pour rester lisible même si la source est minuscule.
      document.body.appendChild(qualityHint);
      qualityHint.hidden = true;
    }
    const msg = `⚠️ Source ${vw}×${vh} : règle la source « Lien » sur 1080×1920 pour un rendu net`;
    if (qualityHintTxt.textContent !== msg) qualityHintTxt.textContent = msg;
    qualityHint.hidden = false;
  }

  function fitStage() {
    const vw = window.innerWidth || 1080;
    const vh = window.innerHeight || 1920;
    stageScale = Math.min(vw / 1080, vh / 1920) || 1;
    if (Math.abs(stageScale - 1) < 0.0005) stageScale = 1;
    if (SUPPORTS_ZOOM) {
      stage.style.transform = 'none';
      stage.style.zoom = String(stageScale);
      // CSS zoom met aussi left/top à l'échelle : on divise par l'échelle pour
      // obtenir un décalage visuel entier (pas de demi-pixel flou).
      const left = Math.round((vw - 1080 * stageScale) / 2);
      const top = Math.round((vh - 1920 * stageScale) / 2);
      stage.style.left = (left / stageScale) + 'px';
      stage.style.top = (top / stageScale) + 'px';
    } else if (stageScale === 1) {
      stage.style.zoom = '';
      stage.style.transform = 'none';
      stage.style.left = Math.round((vw - 1080) / 2) + 'px';
      stage.style.top = Math.round((vh - 1920) / 2) + 'px';
    } else {
      stage.style.zoom = '';
      stage.style.left = '50%';
      stage.style.top = '50%';
      stage.style.transform = `translate(-50%, -50%) scale(${stageScale})`;
    }
    updateQualityHint(vw, vh);
  }
  window.addEventListener('resize', fitStage);
  fitStage();

  // ── Utilitaires ───────────────────────────────────────────────────────────
  function nameColor(name) {
    const palette = ['#ff7ab8', '#7ce9ff', '#ffd86b', '#9dffc4', '#c4a6ff', '#ffa07a', '#8fd3ff', '#ff9ce6'];
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return palette[Math.abs(h) % palette.length];
  }

  function avatarHtml(user, cls) {
    const name = String((user && (user.nickname || user.uniqueId)) || '?');
    const initial = esc(name.trim().charAt(0).toUpperCase() || '?');
    const avatar = user && user.avatar ? esc(user.avatar) : '';
    const img = avatar ? `<img src="${avatar}" referrerpolicy="no-referrer" alt="" onerror="this.remove()">` : '';
    return `<span class="avatar ${cls || ''}"><span>${initial}</span>${img}</span>`;
  }

  function rankHtml(rank, big) {
    if (rank === 1) return '<span class="rank-ico">👑</span>';
    if (rank === 2) return '<span class="rank-ico">🥈</span>';
    if (rank === 3) return '<span class="rank-ico">🥉</span>';
    return `<span class="rank-num">${rank}</span>`;
  }

  // ── Chargement du logo ────────────────────────────────────────────────────
  // Le chargement (réseau + décodage) ne dessine rien tant que le logo n'est
  // pas confirmé courant : un logo obsolète ne peut jamais écraser l'écran.
  async function loadLogo(logo, key) {
    const seq = ++loadSeq;
    curKey = key;
    imgReady = false;
    loadingOverlay.classList.add('show');
    const base = logo.imageUrl;
    try {
      const img = await renderer.fetchImage(base + '?r=' + encodeURIComponent(key));
      if (seq !== loadSeq) return;
      renderer.setImage(img);
      imgReady = true;
      loadingOverlay.classList.remove('show');
      applyLiveProgress(true);
    } catch (err) {
      if (seq !== loadSeq) return;
      try {
        await new Promise(r => setTimeout(r, 700));
        if (seq !== loadSeq) return;
        const img = await renderer.fetchImage(base + '?r=' + encodeURIComponent(key) + '&retry=1');
        if (seq !== loadSeq) return;
        renderer.setImage(img);
        imgReady = true;
        loadingOverlay.classList.remove('show');
        applyLiveProgress(true);
      } catch (err2) {
        if (seq !== loadSeq) return;
        imgReady = false;
        loadingOverlay.classList.remove('show');
        const txt = loadingOverlay.querySelector('.idle-txt');
        if (txt) txt.textContent = 'Logo introuvable';
      }
    }
  }

  // ── Rendu état ────────────────────────────────────────────────────────────
  function applyState(st) {
    // Ignore un état plus ancien qu'un état déjà appliqué (réponse retardée ou
    // instance froide restée sur son amorçage rev 0).
    const rev = Number(st && st.rev) || 0;
    if (lastStateRev > 0 && rev < lastStateRev) return;
    if (rev > lastStateRev) lastStateRev = rev;
    if (st && st.sync) lastSync = st.sync;
    state = st;
    serverOffset = (st.serverNow || Date.now()) - Date.now();

    stage.classList.toggle('bg-transparent', st.settings.background === 'transparent');
    stage.classList.toggle('bg-gradient', st.settings.background !== 'transparent');
    const mixSettings = st.settings || {};
    if (window.LiveAudio) {
      window.LiveAudio.setMix({
        master: typeof mixSettings.masterVolume === 'number' ? mixSettings.masterVolume : 0.85,
        alerts: typeof mixSettings.alertsVolume === 'number' ? mixSettings.alertsVolume : 1,
        voice: typeof mixSettings.voiceVolume === 'number' ? mixSettings.voiceVolume : 1,
      });
    }
    if (musicPlayer) {
      musicPlayer.apply({
        ...((st.settings && st.settings.music) || {}),
        master: typeof mixSettings.masterVolume === 'number' ? mixSettings.masterVolume : 1,
      });
    }
    renderMusicPerk(st);

    $('roundNum').textContent = '#' + (st.round || 0);
    $('cardRound').textContent = '#' + (st.round || 0);

    const cur = st.current;
    if (cur && cur.cat) {
      catBadge.textContent = `${CAT_EMOJI[cur.cat] || '🎯'} ${cur.cat.toUpperCase()}`;
      catBadge.hidden = false;
    } else {
      catBadge.hidden = true;
    }

    // logo
    if (cur) {
      const key = (st.round || 0) + ':' + cur.id;
      if (key !== curKey || !imgReady) {
        if (key !== curKey) loadLogo(cur, key);
      }
      idleOverlay.classList.remove('show');
    } else {
      loadSeq += 1; // annule tout chargement de logo encore en cours
      curKey = null;
      imgReady = false;
      renderer.clear();
      loadingOverlay.classList.remove('show');
      idleOverlay.classList.add('show');
    }

    const revealed = st.phase === 'revealed';
    stage.classList.toggle('revealed', revealed);
    logoCard.classList.toggle('revealed', revealed);
    logoCard.classList.toggle('paused', !!st.paused && !revealed);

    pausedOverlay.classList.toggle('show', !!(cur && st.paused && st.phase === 'playing'));

    // bannière : à la révélation, on affiche la réponse et la première
    // personne à l'avoir trouvée (le logo reste caché pendant la recherche).
    if (revealed && cur) {
      winnerBanner.classList.add('show');
      if (st.winner) {
        winnerBanner.classList.remove('manual');
        $('winnerIco').textContent = '🥇';
        $('winnerTitle').textContent = `Premier trouveur : @${st.winner.nickname}`;
        $('winnerSub').innerHTML = `✅ La réponse était : <b>${esc(cur.name || '?')}</b> • +${st.winner.points} pts`;
      } else {
        winnerBanner.classList.add('manual');
        $('winnerIco').textContent = '💡';
        $('winnerTitle').textContent = `La réponse était : ${cur.name || '?'}`;
        $('winnerSub').textContent = 'Personne n\'a trouvé à temps. Prépare-toi pour le prochain logo…';
      }
      celebrateReveal(st, cur);
    } else {
      winnerBanner.classList.remove('show', 'manual');
    }

    // sous-titre
    let sub;
    if (revealed) sub = st.nextAt ? 'Prépare-toi pour le prochain logo…' : 'En attente du prochain logo…';
    else if (st.paused) sub = 'Jeu en pause ⏸';
    else sub = 'Écris ta réponse dans le chat 💬';
    if (subtitle.textContent !== sub) subtitle.textContent = sub;

    // panneaux + mise en page personnalisée
    const s = st.settings || {};
    const incomingLayout = normalizeLayout(s.layout);
    if (!EDITOR) {
      applyLayout(reconcileLayout(incomingLayout, Math.max(0, Math.round(Number(s.layoutUpdatedAt) || 0))));
    } else if (!layoutInitialized || (!layoutFromParent && !editorDirty)) {
      applyLayout(incomingLayout);
      layoutInitialized = true;
    }

    renderGiftBoard(st.giftBoard || [], st.stats || {});
    renderGuessBoard(st.guessBoard || []);
    if (layout.chat.visible || EDITOR) renderChat(st.chat || []);

    // événements récents (alertes cadeaux, musique choisie) puis rendu de la progression
    ingestEvents(st.events);
    // Rattrapage si l'overlay vient de se connecter juste après une demande de musique.
    const activeReq = st.activeMusicRequest;
    if (activeReq && activeReq.status === 'playing' && activeReq.videoId) {
      const age = Date.now() + serverOffset - (Number(activeReq.at) || 0);
      if (age >= -5000 && age < 30000) {
        if (maybePlayMusicRequest(activeReq)) {
          const u = activeReq.user || {};
          const who = u.nickname || u.uniqueId || 'un viewer';
          showMusicNotice('🎵 <b>@' + esc(who) + '</b> a choisi : <b>' + esc(activeReq.title || 'Musique') + '</b>' + (activeReq.author ? ' — ' + esc(activeReq.author) : ''), 'play', 9000);
        }
      }
    }
    if (window.ServerCheck) window.ServerCheck.noteState();
    applyLiveProgress(true);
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

  function applyLiveProgress(force) {
    if (!state) return;
    const now = Date.now() + serverOffset;
    const p = computeProgress(now);
    const b = computeBlock(p);
    const pctText = Math.round(p * 100) + '%';
    if (progressFill.style.width !== pctText) progressFill.style.width = pctText;
    if (progressPct.textContent !== pctText) progressPct.textContent = pctText;
    const label = state.phase === 'revealed' ? 'TERMINÉ' : 'RÉVÉLATION';
    if (progressLabel.textContent !== label) progressLabel.textContent = label;
    if (force || b !== liveBlock) {
      liveBlock = b;
      if (imgReady && state.current) renderer.draw(b);
    }
    tickCountdown(p);
  }

  function tickCountdown(progress) {
    if (!state) return;
    const now = Date.now() + serverOffset;
    const st = state;
    const p = progress == null ? computeProgress(now) : progress;
    let text;
    if (st.phase === 'revealed') {
      if (st.nextAt) {
        const left = Math.max(0, Math.ceil((st.nextAt - now) / 1000));
        text = `⏳ Prochain logo dans ${left}s`;
      } else {
        text = '⏭ En attente du prochain logo…';
      }
    } else if (st.paused) {
      text = '⏸ Jeu en pause';
    } else if (p >= 0.999) {
      text = '👀 Révélation du logo…';
    } else {
      text = '💬 Écris ta réponse dans le chat !';
    }
    if (progressHint.textContent !== text) progressHint.textContent = text;
  }
  setInterval(() => applyLiveProgress(false), 200);

  function renderGiftBoard(board, stats) {
    $('giftTotal').textContent = stats.diamonds ? `${nf.format(stats.diamonds)} 💎` : '';
    if (!board.length) {
      giftList.innerHTML = '';
      giftEmpty.classList.add('show');
      return;
    }
    giftEmpty.classList.remove('show');
    const rows = board.slice(0, 7).map((g, i) => {
      const rank = i + 1;
      const prev = prevGiftDiamonds.get(g.uniqueId);
      const bump = prev !== undefined && prev !== g.diamonds ? ' bump' : '';
      return `<div class="gift-row rank-${rank}${bump}">
        <div class="g-rank">${rankHtml(rank)}</div>
        ${avatarHtml(g, '')}
        <div class="g-meta">
          <div class="g-name">${esc(g.nickname || g.uniqueId)}</div>
          <div class="g-last">${g.lastGift ? 'Dernier : ' + esc(g.lastGift) : (g.gifts || 0) + ' cadeau(x)'}</div>
        </div>
        <div class="g-diamonds"><span class="gem">💎</span>${nf.format(g.diamonds || 0)}</div>
      </div>`;
    }).join('');
    giftList.innerHTML = rows;
    prevGiftDiamonds = new Map(board.map(g => [g.uniqueId, g.diamonds]));
  }

  function renderGuessBoard(board) {
    const size = Math.max(1, Math.min(10, Math.round(
      Number(state && state.settings && state.settings.guessBoardSize) || 10
    )));
    const rows = Array.isArray(board) ? board.slice(0, size) : [];
    if (guessPanel) {
      guessPanel.classList.toggle('compact', rows.length >= 4 && rows.length <= 5);
      guessPanel.classList.toggle('dense', rows.length >= 6);
    }
    if (!rows.length) {
      guessList.innerHTML = '';
      guessEmpty.classList.add('show');
      return;
    }
    guessEmpty.classList.remove('show');
    guessList.innerHTML = rows.map((g, i) => {
      const rank = i + 1;
      return `<div class="guess-row r${rank}">
        <div class="g-rank">${rankHtml(rank)}</div>
        ${avatarHtml(g, '')}
        <div class="g-name">${esc(g.nickname || g.uniqueId)}</div>
        <div class="guess-pts">${nf.format(g.points || 0)}<small>pts</small></div>
      </div>`;
    }).join('');
  }

  function chatRowHtml(m) {
    if (m.system) return `<div class="chat-row system">${esc(m.text)}</div>`;
    const u = m.user || {};
    return `<div class="chat-row${m.correct ? ' correct' : ''}">
      ${avatarHtml(u, 'chat-avatar')}
      <div class="chat-body"><span class="chat-name" style="color:${nameColor(u.nickname)}">${esc(u.nickname || u.uniqueId)}</span>${esc(m.text)}${m.correct ? ' <span class="chat-ok">✅</span>' : ''}</div>
    </div>`;
  }

  function renderChat(chat) {
    if (!chat.length) {
      if (chatLastId === null) return;
    }
    const lastIdx = chatLastId ? chat.findIndex(m => m.id === chatLastId) : -1;
    let incoming;
    if (!chatLastId || lastIdx === -1) {
      // reconstruction : on garde les 7 derniers
      chatList.innerHTML = '';
      incoming = chat.slice(-7);
    } else if (lastIdx === chat.length - 1) {
      return; // rien de nouveau
    } else {
      incoming = chat.slice(lastIdx + 1);
    }
    if (!incoming.length) return;
    const frag = document.createDocumentFragment();
    for (const m of incoming) {
      const div = document.createElement('div');
      div.innerHTML = chatRowHtml(m).trim();
      frag.appendChild(div.firstElementChild);
    }
    chatList.appendChild(frag);
    while (chatList.children.length > 7) chatList.removeChild(chatList.firstElementChild);
    chatLastId = chat[chat.length - 1].id;
  }

  // ── Alertes cadeaux ───────────────────────────────────────────────────────
  const TIER_EMOJI = ['🎁', '✨', '🔥', '👑'];

  function showGiftAlert(evt) {
    const tier = Math.max(0, Math.min(3, Number(evt.tier) || 0));
    const thanksTxt = `<span class="alert-thanks">Merci pour le soutien ! 💜</span>`;
    const pickTxt = evt.musicPickEarned
      ? `<div class="alert-music">🎵 Choisis la musique dans ton prochain message !</div>`
      : '';
    const el = document.createElement('div');
    el.className = `gift-alert tier-${tier}`;
    el.innerHTML = `
      <div class="alert-avatar"><span>${esc(String(evt.user && (evt.user.nickname || evt.user.uniqueId) || '?').charAt(0).toUpperCase())}</span>${evt.user && evt.user.avatar ? `<img src="${esc(evt.user.avatar)}" referrerpolicy="no-referrer" alt="" onerror="this.remove()">` : ''}</div>
      <div class="alert-main">
        <div class="alert-top"><span class="alert-user">@${esc(evt.user && evt.user.nickname || 'viewer')}</span> a envoyé</div>
        <div class="alert-gift"><span class="alert-gift-name">${esc(evt.giftName || 'Cadeau')}</span><span class="alert-count">x${evt.count || 1}</span></div>
        <div class="alert-bottom"><span class="alert-diamonds">💎 ${nf.format(evt.totalDiamonds || 0)}</span>${thanksTxt}</div>
        ${pickTxt}
      </div>
      <div class="alert-emoji">${TIER_EMOJI[tier]}</div>`;
    giftAlerts.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));

    if (state && !MUTE_AUDIO) window.LiveAudio.play('gift', tier, state.sounds);
    if (tier >= 3) {
      screenFlash.classList.remove('flash');
      void screenFlash.offsetWidth;
      screenFlash.classList.add('flash');
      burstConfetti(170, { x: 540, y: 470, spread: 300 });
    } else if (tier === 2) {
      burstConfetti(60, { x: 540, y: 470, spread: 200 });
    }
  }

  function hideGiftAlert() {
    const el = giftAlerts.querySelector('.gift-alert');
    if (!el) return;
    el.classList.remove('show');
    el.classList.add('out');
    setTimeout(() => { try { el.remove(); } catch { /* ignore */ } }, 320);
  }

  function processGiftQueue() {
    if (alertBusy || !giftQueue.length) return;
    alertBusy = true;
    const evt = giftQueue.shift();
    showGiftAlert(evt);
    const baseDur = evt.tier >= 3 ? 4300 : evt.tier === 2 ? 3400 : 2900;
    const dur = baseDur + (evt.musicPickEarned ? 800 : 0);
    setTimeout(() => {
      hideGiftAlert();
      setTimeout(() => { alertBusy = false; processGiftQueue(); }, 300);
    }, dur);
  }

  // ── Grand classement des devineurs (tous les 5 logos) ────────────────────
  function hideGuessShowcase() {
    if (!guessShowcase) return;
    guessShowcase.classList.remove('show');
    if (showcaseHideTimer) { clearTimeout(showcaseHideTimer); showcaseHideTimer = null; }
    showcaseHideTimer = setTimeout(() => {
      showcaseHideTimer = null;
      if (guessShowcase && !guessShowcase.classList.contains('show')) {
        guessShowcase.hidden = true;
        guessShowcase.setAttribute('aria-hidden', 'true');
      }
    }, 420);
  }

  function showGuessShowcase(round) {
    if (EDITOR || !guessShowcase || !gsList) return;
    const all = state && Array.isArray(state.guessBoard) ? state.guessBoard : [];
    const rows = all.slice(0, 10);
    if (gsSub) {
      const r = Number(round) || (state && state.round) || 0;
      gsSub.textContent = r > 0 ? 'Palmarès après ' + r + ' logos !' : 'Tous les 5 logos !';
    }
    if (!rows.length) {
      gsList.innerHTML = '<div class="gs-empty">Aucun devineur pour le moment…<br>Sois le premier à trouver le prochain logo ! 🎯</div>';
    } else {
      gsList.innerHTML = rows.map((g, i) => {
        const rank = i + 1;
        const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : String(rank);
        return `<div class="gs-row r${rank}" style="--d:${(0.08 + i * 0.06).toFixed(2)}s">
          <div class="gs-rank">${medal}</div>
          ${avatarHtml(g, '')}
          <div class="gs-name">${esc(g.nickname || g.uniqueId)}</div>
          <div class="gs-pts">${nf.format(g.points || 0)}<small>pts</small></div>
        </div>`;
      }).join('');
    }
    if (showcaseTimer) { clearTimeout(showcaseTimer); showcaseTimer = null; }
    if (showcaseHideTimer) { clearTimeout(showcaseHideTimer); showcaseHideTimer = null; }
    guessShowcase.hidden = false;
    guessShowcase.setAttribute('aria-hidden', 'false');
    guessShowcase.classList.remove('show');
    void guessShowcase.offsetWidth;
    guessShowcase.classList.add('show');
    if (typeof burstConfetti === 'function') {
      try { burstConfetti(90, { x: 540, y: 700, spread: 460 }); } catch { /* ignore */ }
    }
    showcaseTimer = setTimeout(() => {
      showcaseTimer = null;
      hideGuessShowcase();
    }, 5200);
  }

  function handleEvent(evt) {
    if (!evt || !evt.type) return;
    if (evt.type === 'newRound') {
      const round = Number(evt.round) || 0;
      if (round > 0 && round % 5 === 0) {
        setTimeout(() => showGuessShowcase(round), 450);
      }
    } else if (evt.type === 'gift') {
      giftQueue.push(evt);
      processGiftQueue();
    } else if (evt.type === 'musicPlay') {
      const req = evt.request || null;
      if (req) {
        const user = req.user || {};
        const who = user.nickname || user.uniqueId || 'un viewer';
        maybePlayMusicRequest(req);
        if (window.LiveAudio) { try { window.LiveAudio.unlock(); } catch { /* ignore */ } }
        showMusicNotice('🎵 <b>@' + esc(who) + '</b> a choisi : <b>' + esc(req.title || 'Musique') + '</b>' + (req.author ? ' — ' + esc(req.author) : ''), 'play', 9000);
      }
    } else if (evt.type === 'musicRequestError') {
      const user = evt.user || {};
      const who = user.nickname || user.uniqueId || 'viewer';
      showMusicNotice(
        '❌ <b>@' + esc(who) + '</b> : ' + esc(evt.error || 'Musique introuvable.')
          + '<br><small>🎵 La musique en cours continue' + (evt.refunded ? ' • crédit conservé' : '') + '.</small>',
        'error',
        8000
      );
    }
  }

  // ── Déduplication / ingestion des événements ──────────────────────────────
  function eventSeqOf(evt) {
    if (!evt) return 0;
    const m = /^e(\d+)$/.exec(String(evt.id || ''));
    return m ? Number(m[1]) : 0;
  }

  /** Traite les événements inclus dans un snapshot d'état (champ events[]). */
  function ingestEvents(list) {
    const evts = Array.isArray(list) ? list : [];
    if (!eventsInitialized) {
      // premier état reçu : on marque les événements déjà présents comme vus
      // (on ne rejoue pas les alertes d'avant l'ouverture de la page)
      eventsInitialized = true;
      let maxSeq = lastEventSeq;
      for (const e of evts) maxSeq = Math.max(maxSeq, eventSeqOf(e));
      lastEventSeq = maxSeq;
      return;
    }
    const fresh = evts
      .filter(e => eventSeqOf(e) > lastEventSeq)
      .sort((a, b) => eventSeqOf(a) - eventSeqOf(b));
    for (const e of fresh) {
      lastEventSeq = Math.max(lastEventSeq, eventSeqOf(e));
      handleEvent(e);
    }
  }

  /** Traite un événement reçu isolément (message WebSocket { type: 'event' }). */
  function dispatchEvent(evt) {
    if (!evt || !evt.type) return;
    const seq = eventSeqOf(evt);
    if (!eventsInitialized) {
      eventsInitialized = true;
      lastEventSeq = seq > 0 ? seq - 1 : 0;
    }
    if (seq > 0 && seq <= lastEventSeq) return;
    if (seq > lastEventSeq) lastEventSeq = seq;
    handleEvent(evt);
  }

  // ── Confettis ─────────────────────────────────────────────────────────────
  const cvs = $('confetti');
  const cctx = cvs.getContext('2d');
  let particles = [];
  let confettiRunning = false;

  function burstConfetti(n, opts) {
    const o = opts || {};
    const cx = o.x == null ? 540 : o.x;
    const cy = o.y == null ? 500 : o.y;
    const spread = o.spread == null ? 300 : o.spread;
    const colors = ['#ff3d9a', '#ffd43b', '#35e6ff', '#a855f7', '#3ee88f', '#ffffff', '#ff8a3d'];
    for (let i = 0; i < n; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.95;
      const speed = 9 + Math.random() * 19;
      particles.push({
        x: cx + (Math.random() - 0.5) * spread * 0.6,
        y: cy + (Math.random() - 0.5) * 40,
        vx: Math.cos(angle) * speed + (Math.random() - 0.5) * 7,
        vy: Math.sin(angle) * speed - 3,
        g: 0.36 + Math.random() * 0.2,
        w: 10 + Math.random() * 13,
        h: 6 + Math.random() * 10,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.36,
        color: colors[(Math.random() * colors.length) | 0],
        life: 1,
        decay: 0.006 + Math.random() * 0.007,
        shape: Math.random() < 0.25 ? 'circle' : 'rect',
      });
    }
    if (!confettiRunning) {
      confettiRunning = true;
      requestAnimationFrame(stepConfetti);
    }
  }

  function stepConfetti() {
    cctx.clearRect(0, 0, 1080, 1920);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.vy += p.g;
      p.vx *= 0.992;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      p.life -= p.decay;
      if (p.life <= 0 || p.y > 2040) { particles.splice(i, 1); continue; }
      cctx.save();
      cctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.4));
      cctx.translate(p.x, p.y);
      cctx.rotate(p.rot);
      cctx.fillStyle = p.color;
      if (p.shape === 'circle') {
        cctx.beginPath();
        cctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
        cctx.fill();
      } else {
        cctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      cctx.restore();
    }
    if (particles.length) {
      requestAnimationFrame(stepConfetti);
    } else {
      confettiRunning = false;
      cctx.clearRect(0, 0, 1080, 1920);
    }
  }

  // ── WebSocket + polling de secours ────────────────────────────────────────
  function noteStateArrived() {
    awaitingState = false;
    lastStateAt = Date.now();
    if (connWarnTimer) { clearTimeout(connWarnTimer); connWarnTimer = null; }
    if (healthTimer) { clearTimeout(healthTimer); healthTimer = null; }
    connBadge.hidden = true;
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
      const res = await fetch('/api/state?role=overlay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-dtl-role': 'overlay' },
        cache: 'no-store',
        body: JSON.stringify({ role: 'overlay', sync: lastSync || null }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.settings && pollActive) {
          reconnectDelay = 800;
          noteStateArrived();
          applyState(data);
        }
      }
    } catch { /* serveur injoignable : le timer de reconnexion gère le badge */ }
    if (pollActive) pollTimer = setTimeout(pollState, 650);
  }

  function startPolling() {
    if (location.protocol === 'file:') return;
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
    // Le badge n'apparaît que si AUCUN état (WebSocket ou polling) n'arrive
    // pendant 2,5 s : sur Vercel le polling continue de mettre l'overlay à jour.
    connWarnTimer = setTimeout(() => {
      connWarnTimer = null;
      if (Date.now() - lastStateAt < 2300) return;
      connBadge.hidden = false;
      connBadge.textContent = 'Reconnexion à l\'overlay…';
    }, 2500);
  }

  async function initRealtime() {
    if (location.protocol === 'file:') return;
    // Sur Vercel, /api/health indique ws:false : on reste en polling, sans
    // tentative WebSocket inutile (ni erreur 404 dans la console).
    let tryWs = true;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        if (info && info.ws === false) tryWs = false;
      }
    } catch { /* serveur momentanément injoignable : le polling continue */ }
    if (tryWs) connectWS();
  }

  function connectWS() {
    if (location.protocol === 'file:') return; // page ouverte sans serveur : la bannière d'aide s'affiche
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    awaitingState = !state;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try { ws = new WebSocket(`${proto}://${location.host}/ws?role=overlay`); }
    catch (err) { ws = null; startPolling(); armOfflineWarning(); scheduleReconnect(); scheduleHealthCheck(); return; }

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
      } else if (data.type === 'event') {
        dispatchEvent(data.event);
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

  // Ping pour garder la connexion active
  setInterval(() => {
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ type: 'ping' })); } catch { /* ignore */ }
    }
  }, 25000);

  // Si le WebSocket reste ouvert mais silencieux (ou n'aboutit jamais), le
  // polling prend le relais automatiquement.
  setInterval(() => {
    if (location.protocol === 'file:') return;
    if (!pollActive && Date.now() - lastStateAt > 2500) startPolling();
  }, 1500);

  // Bouton « Activer le son » : les navigateurs bloquent l'autoplay sans geste.
  // Un clic déverrouille l'AudioContext, la musique et les alertes.
  function initSoundPill() {
    if (EDITOR || MUTE_AUDIO || !soundPill || !window.LiveAudio) {
      if (soundPill) soundPill.hidden = true;
      return;
    }
    const render = (s) => {
      const st = s || (window.LiveAudio.getState && window.LiveAudio.getState());
      if (!st) return;
      if (st.unlocked) {
        soundPill.hidden = true;
        soundPill.classList.add('on');
      } else {
        soundPill.hidden = false;
        soundPill.classList.remove('on');
        if (soundPillIco) soundPillIco.textContent = st.supported === false ? '🔇' : '🔊';
        if (soundPillText) soundPillText.textContent = st.supported === false ? 'Son indisponible' : 'Activer le son';
      }
    };
    window.LiveAudio.onChange(render);
    soundPill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.LiveAudio.unlock();
      // Relance la musique si elle attendait un geste utilisateur.
      try {
        if (musicPlayer && state && state.settings) {
          const s = state.settings;
          musicPlayer.apply({
            ...(s.music || {}),
            master: typeof s.masterVolume === 'number' ? s.masterVolume : 1,
          });
        }
      } catch { /* ignore */ }
    });
  }

  // Vérifie le serveur au chargement (bannière d'aide si besoin).
  if (window.ServerCheck) window.ServerCheck.verify();
  initSoundPill();

  // Démarre le polling immédiatement (rapide sur Vercel), puis le WebSocket
  // prend le relais dès qu'il fonctionne (local / Render / Docker).

  startPolling();
  initRealtime();
})();
