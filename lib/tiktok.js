'use strict';

const EventEmitter = require('events');
const { sanitizeUsername } = require('./usernames');

const EULER_KEY_URL = 'https://www.eulerstream.com/';

// tiktok-live-connector est un paquet ESM : on le charge à la demande via
// import() dynamique au moment de se connecter. Ainsi, même si le runtime
// Vercel ne peut pas charger ce paquet, le site (studio, overlay, jeu, musique)
// reste 100 % fonctionnel et la connexion TikTok renvoie une erreur claire.
let tlcPromise = null;
function loadTikTokLib() {
  if (!tlcPromise) {
    tlcPromise = import('tiktok-live-connector').then((m) => {
      const mod = m && m.TikTokLiveConnection ? m : (m && m.default && m.default.TikTokLiveConnection ? m.default : m);
      return {
        TikTokLiveConnection: mod.TikTokLiveConnection,
        WebcastEvent: mod.WebcastEvent,
        ControlEvent: mod.ControlEvent,
        SignConfig: mod.SignConfig,
        createEulerClients: mod.createEulerClients,
      };
    }).catch((err) => {
      tlcPromise = null;
      throw new Error('Bibliothèque TikTok indisponible sur ce serveur : ' + ((err && err.message) || err));
    });
  }
  return tlcPromise;
}

function pickAvatar(u) {
  const img = u.avatarThumb || u.avatarMedium || u.avatarLarge || u.avatarJpg;
  if (!img) return '';
  if (Array.isArray(img.urlList) && img.urlList.length) return img.urlList.find(Boolean) || '';
  return img.url || '';
}

function normUser(u) {
  if (!u) return { uniqueId: '', nickname: 'Anonyme', avatar: '', userId: '' };
  const rawId = u.idStr || (u.id != null ? String(u.id) : '') || u.userId || '';
  const uniqueId = u.uniqueId || u.displayId || rawId || u.nickname || 'viewer';
  return {
    uniqueId: String(uniqueId),
    nickname: String(u.nickname || uniqueId),
    avatar: pickAvatar(u),
    userId: String(u.userId || rawId || uniqueId),
  };
}

function normGift(data) {
  const user = normUser(data.user);
  const gift = data.gift || {};
  const ext = data.extendedGiftInfo || {};
  const giftName = String(gift.name || ext.name || data.giftName || 'Cadeau');
  let diamonds = Number(gift.diamondCount != null ? gift.diamondCount : ext.diamondCount);
  if (!Number.isFinite(diamonds)) diamonds = 0;
  let repeatCount = Number(data.repeatCount || data.comboCount || 1);
  if (!Number.isFinite(repeatCount) || repeatCount < 1) repeatCount = 1;
  let repeatEnd = true;
  if (data.repeatEnd !== undefined) {
    repeatEnd = typeof data.repeatEnd === 'number' ? data.repeatEnd !== 0 : !!data.repeatEnd;
  }
  const giftId = String(data.giftId || gift.id || ext.id || '');
  return { user, giftId, giftName, diamonds, repeatCount, repeatEnd };
}

function extractViewers(data) {
  if (!data) return null;
  const candidates = [
    data.total, data.totalUser, data.userCount, data.viewerCount, data.popStr,
    data.stats && data.stats.total_user, data.stats && data.stats.user_count,
    data.roomInfo && data.roomInfo.stats && data.roomInfo.stats.total_user,
  ];
  for (const c of candidates) {
    if (c == null || c === '') continue;
    const n = parseInt(c, 10);
    if (Number.isFinite(n) && n >= 0 && n < 100000000) return n;
  }
  return null;
}

function mapTikTokError(err) {
  const name = (err && (err.name || (err.constructor && err.constructor.name))) || '';
  const msg = String((err && err.message) || '');
  const causeMsg = String((err && err.cause && err.cause.message) || '');
  const all = name + ' ' + msg + ' ' + causeMsg;
  if (/UserOfflineError/i.test(all) || /isn't online|is not online|not live|offline|isn't live|is not live/i.test(all)) {
    return "Ce compte n'est pas en live actuellement. Lance ton live TikTok, puis reconnecte-toi.";
  }
  if (/InvalidUniqueIdError/i.test(all)) return "Pseudo TikTok invalide. Vérifie le nom d'utilisateur.";
  if (/Anonymous access is not available|x-api-key|create a free api key/i.test(all)) {
    return `TikTok exige une clé API Euler Stream gratuite depuis ce réseau. Crée ta clé gratuite sur ${EULER_KEY_URL}, colle-la dans « Clé API Euler Stream » puis reconnecte-toi.`;
  }
  if (/invalid api key|api key (?:is )?(?:invalid|missing|required)|clé api.*invalide/i.test(all)) {
    return `Clé API Euler Stream invalide ou expirée. Vérifie-la sur ${EULER_KEY_URL} puis reconnecte-toi.`;
  }
  if (/user_not_found|Failed to retrieve Room ID|fetchRoomIdRoute|RoomIdRoute|Room ID from all sources/i.test(all)) {
    return "Impossible de trouver le live de ce compte. Vérifie le pseudo TikTok et assure-toi que ton live est bien lancé.";
  }
  if (/SignatureRateLimitError|rate.?limit|status 429|too many requests/i.test(all)) {
    return "Limite de signatures TikTok atteinte. Ajoute une clé API Euler Stream (gratuite) dans « Clé API Euler Stream » puis réessaie.";
  }
  if (/status 401|status 403/i.test(all) && /sign|euler|api/i.test(all)) {
    return `Clé API Euler Stream requise ou invalide. Crée une clé gratuite sur ${EULER_KEY_URL}, colle-la dans « Clé API Euler Stream » puis reconnecte-toi.`;
  }
  if (/PremiumFeatureError|requires a Business plan|Business plan/i.test(all)) {
    return `Cette route TikTok nécessite une offre Euler Stream Business (ou utilise une clé API valide). Vérifie ta clé sur ${EULER_KEY_URL}.`;
  }
  if (/timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(all)) {
    return "Impossible de joindre TikTok. Vérifie ta connexion internet puis réessaie.";
  }
  return msg || causeMsg || "Erreur de connexion à TikTok.";
}

function retryKindForMessage(msg) {
  const s = String(msg || '');
  if (/Limite de signatures|rate.?limit|429|trop de requêtes/i.test(s)) return 'rate_limit';
  if (/Euler Stream|Clé API|clé API|api key/i.test(s)) return 'auth';
  if (/pas en live actuellement|Impossible de trouver le live/i.test(s)) return 'offline';
  if (/terminé/i.test(s)) return 'stream_end';
  if (/Connexion perdue/i.test(s)) return 'disconnect';
  return 'error';
}

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (t.unref) t.unref(); });

class TikTokManager extends EventEmitter {
  constructor() {
    super();
    this.conn = null;
    this.status = 'disconnected'; // disconnected | connecting | reconnecting | connected | error
    this.username = '';
    this.error = '';
    this.roomId = '';
    this._autoReconnect = true;
    this.creds = { apiKey: '', sessionId: '', ttTargetIdc: '' };
    this.manualDisconnect = false;
    this.retryTimer = null;
    this.retryAttempt = 0;
    this.nextRetryAt = 0;
    this._connectSeq = 0;
    this._connectedAt = 0;
    this._stableTimer = null;
    this._connectTimeoutMs = Math.max(10000, Number(process.env.TIKTOK_CONNECT_TIMEOUT_MS) || 40000);
    this._wasReconnecting = false;
  }

  get autoReconnect() { return this._autoReconnect !== false; }
  set autoReconnect(value) {
    const next = !!value;
    const prev = this._autoReconnect !== false;
    this._autoReconnect = next;
    if (prev && !next && this.retryTimer) {
      // L'utilisateur coupe la reconnexion automatique : on annule la
      // tentative programmée au lieu de laisser un timer relancer TikTok.
      this._clearRetryTimer();
      if (this.status === 'reconnecting') {
        this._wasReconnecting = true;
        this._setStatus('disconnected', this.error);
      }
    } else if (!prev && next && this._wasReconnecting && !this.retryTimer && this.username) {
      this._wasReconnecting = false;
      this._scheduleRetry('disconnect');
    }
  }

  snapshot() {
    const nextRetryAt = this.retryTimer && this.nextRetryAt ? this.nextRetryAt : 0;
    return {
      status: this.status,
      username: this.username,
      error: this.error,
      roomId: this.roomId,
      autoReconnect: this.autoReconnect,
      retryAttempt: this.retryAttempt,
      nextRetryAt: nextRetryAt || null,
      retryInSec: nextRetryAt ? Math.max(0, Math.ceil((nextRetryAt - Date.now()) / 1000)) : 0,
    };
  }

  _setStatus(status, error = '') {
    this.status = status;
    this.error = error || '';
    this.emit('status', this.snapshot());
  }

  _clearRetryTimer() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.nextRetryAt = 0;
  }

  _clearStableTimer() {
    if (this._stableTimer) { clearTimeout(this._stableTimer); this._stableTimer = null; }
  }

  // Une connexion doit rester stable (60 s) avant de réinitialiser le
  // backoff : sinon une connexion qui saute aussitôt relance en boucle à
  // 4 s et fait grimper les limites de signatures Euler Stream.
  _armStableReset() {
    this._clearStableTimer();
    this._stableTimer = setTimeout(() => {
      this._stableTimer = null;
      if (this.status === 'connected') this.retryAttempt = 0;
    }, 60000);
    if (this._stableTimer.unref) this._stableTimer.unref();
  }

  _withTimeout(promise, ms, message) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
      if (timer.unref) timer.unref();
    });
    const wrapped = Promise.resolve(promise).finally(() => clearTimeout(timer));
    return Promise.race([wrapped, timeout]);
  }

  async _disposeConn(conn) {
    if (!conn) return;
    if (this.conn === conn) this.conn = null;
    let ws = null;
    try { ws = conn.wsClient; } catch { /* ignore */ }
    try { conn.removeAllListeners(); } catch { /* ignore */ }
    try {
      await Promise.race([
        Promise.resolve(conn.disconnect()).catch(() => {}),
        sleep(2500),
      ]);
    } catch { /* ignore */ }
    if (ws) {
      try { ws.removeAllListeners(); } catch { /* ignore */ }
      try { ws.terminate(); } catch { /* ignore */ }
    }
  }

  async _teardown() {
    const old = this.conn;
    this.conn = null;
    if (old) await this._disposeConn(old);
  }

  async connect({ username, apiKey = '', sessionId = '', ttTargetIdc = '', autoReconnect = true, _retry = false }) {
    const name = sanitizeUsername(username);
    if (!name) throw new Error('Pseudo TikTok manquant');

    const seq = ++this._connectSeq;
    this.manualDisconnect = false;
    this._wasReconnecting = false;
    this._clearRetryTimer();
    this._clearStableTimer();
    this._autoReconnect = !!autoReconnect;
    await this._teardown();
    if (seq !== this._connectSeq) return null;

    this.username = name;
    this.creds = { apiKey: String(apiKey || '').trim(), sessionId: String(sessionId || '').trim(), ttTargetIdc: String(ttTargetIdc || '').trim() };
    this.roomId = '';
    this._connectedAt = 0;
    this._setStatus(_retry ? 'reconnecting' : 'connecting', _retry ? 'Nouvelle tentative de connexion à TikTok…' : '');

    const failConnect = (err, alreadyMapped) => {
      if (seq !== this._connectSeq) return null;
      const msg = alreadyMapped ? err.message : mapTikTokError(err);
      const fatal = /Pseudo TikTok invalide/i.test(msg);
      const canRetry = this.autoReconnect && !this.manualDisconnect && !fatal;
      this.retryAttempt = Math.min(this.retryAttempt, 8);
      if (canRetry) this._scheduleRetry(retryKindForMessage(msg), msg);
      else this._setStatus(fatal ? 'error' : 'disconnected', msg);
      const wrapped = alreadyMapped ? err : new Error(msg);
      if (!alreadyMapped) wrapped.cause = err;
      throw wrapped;
    };

    const envKey = String(process.env.SIGN_API_KEY || process.env.EULER_API_KEY || '').trim();
    const effectiveKey = this.creds.apiKey || envKey;

    const options = {
      processInitialData: false,
      enableExtendedGiftInfo: true,
      // Le SDK coupe le WebSocket après 35 s sans message entrant, même si
      // le live est calme et que nos heartbeats partent : on laisse un délai
      // plus large pour éviter les déconnexions/reconnexions en boucle.
      wsConfigOverrides: {
        DEFAULT_WS_INACTIVITY_TIMEOUT: Math.max(35000, Number(process.env.TIKTOK_WS_INACTIVITY_TIMEOUT_MS) || 120000),
      },
    };
    if (this.creds.sessionId) {
      options.session = {
        cookie: {
          type: 'cookie',
          value: {
            sessionId: this.creds.sessionId,
            ttTargetIdc: this.creds.ttTargetIdc || 'useast1a',
          },
        },
      };
    }

    let conn;
    let lib;
    try {
      lib = await loadTikTokLib();
      if (seq !== this._connectSeq) return null;
      const { TikTokLiveConnection, SignConfig, createEulerClients } = lib;
      // Le SDK met en cache ses clients Euler Stream au premier appel : sans
      // réinitialisation, ajouter une clé API après un premier essai sans clé
      // n'était jamais pris en compte (401 « Anonymous access » à répétition).
      SignConfig.apiKey = effectiveKey || undefined;
      SignConfig.cachedInstances = undefined;
      options.apiClients = createEulerClients();
      conn = new TikTokLiveConnection(name, options);
    } catch (err) {
      return failConnect(err, false);
    }
    this.conn = conn;
    this._wire(conn, lib);

    try {
      const state = await this._withTimeout(conn.connect(), this._connectTimeoutMs, 'TikTok ne répond pas (délai de connexion dépassé).');
      if (seq !== this._connectSeq || this.conn !== conn) return null;
      this.roomId = String((state && state.roomId) || conn.roomId || '');
      this._connectedAt = Date.now();
      this.nextRetryAt = 0;
      this._armStableReset();
      this._setStatus('connected');
      const v = extractViewers(state && state.roomInfo);
      if (v != null) this.emit('viewers', v);
      return state;
    } catch (err) {
      if (seq !== this._connectSeq || this.conn !== conn) return null;
      await this._disposeConn(conn);
      if (seq !== this._connectSeq) return null;
      return failConnect(err, false);
    }
  }

  _wire(conn, lib) {
    const { WebcastEvent, ControlEvent } = lib || {};

    // Perte de connexion ou fin du live : on détache immédiatement l'ancien
    // client (un seul client TikTok actif à la fois) puis on programme une
    // reconnexion avec backoff, sans jamais laisser le statut « connecté ».
    const drop = (message, kind) => {
      if (this.conn !== conn) return;
      this.conn = null;
      this._connectedAt = 0;
      this._clearStableTimer();
      this._disposeConn(conn).catch(() => {});
      if (this.manualDisconnect) { this._setStatus('disconnected'); return; }
      if (this.autoReconnect) this._scheduleRetry(kind, message);
      else this._setStatus('disconnected', message);
    };

    if (WebcastEvent) {
      conn.on(WebcastEvent.CHAT, data => {
        if (this.conn !== conn) return;
        const user = normUser(data.user);
        const comment = data.content || data.comment || '';
        this.emit('chat', { user, comment });
      });

      conn.on(WebcastEvent.GIFT, data => {
        if (this.conn !== conn) return;
        const g = normGift(data);
        if (!g.repeatEnd) return; // on attend la fin du combo pour compter une seule fois
        this.emit('gift', {
          user: g.user,
          giftId: g.giftId,
          giftName: g.giftName,
          diamonds: g.diamonds,
          count: g.repeatCount,
        });
      });

      conn.on(WebcastEvent.LIKE, data => {
        if (this.conn !== conn) return;
        this.emit('like', Math.max(1, Number(data && data.count) || 1));
      });

      conn.on(WebcastEvent.ROOM_USER, data => {
        if (this.conn !== conn) return;
        const n = extractViewers(data);
        if (n != null) this.emit('viewers', n);
      });

      conn.on(WebcastEvent.MEMBER, data => {
        if (this.conn !== conn) return;
        if (data && typeof data.memberCount === 'number' && data.memberCount > 0) {
          // memberCount = nombre de membres dans la room (pas toujours les viewers en direct)
        }
      });

      conn.on(WebcastEvent.STREAM_END, () => {
        drop('Le live TikTok est terminé.', 'stream_end');
      });
    }

    if (ControlEvent) {
      conn.on(ControlEvent.DISCONNECTED, () => {
        drop('Connexion perdue avec TikTok.', 'disconnect');
      });

      conn.on(ControlEvent.ERROR, err => {
        if (this.conn !== conn) return;
        const detail = err && (err.info || err.message || (err.exception && err.exception.message));
        console.warn('[tiktok] erreur:', detail || String(err));
      });
    }
  }

  _scheduleRetry(kind, errorMessage = '') {
    if (this.manualDisconnect || !this.autoReconnect || !this.username) return;
    if (this.retryTimer) return;
    const k = kind || 'error';
    const baseDelays = {
      disconnect: 4000,
      error: 4000,
      stream_end: 15000,
      offline: 15000,
      auth: 30000,
      rate_limit: 45000,
    };
    const base = baseDelays[k] || 4000;
    const attempt = Math.max(0, Math.min(6, this.retryAttempt));
    const delay = Math.min(60000, Math.round(base * Math.pow(1.7, attempt))) + Math.floor(Math.random() * 900);
    this.retryAttempt = Math.min(this.retryAttempt + 1, 8);
    const now = Date.now();
    this.nextRetryAt = now + delay;

    let reason = '';
    if (k === 'disconnect') reason = 'Connexion perdue avec TikTok.';
    else if (k === 'stream_end') reason = 'Le live TikTok est terminé.';
    else reason = String(errorMessage || 'Connexion à TikTok interrompue.');
    const sec = Math.max(1, Math.round(delay / 1000));
    this._setStatus('reconnecting', `${reason} Nouvelle tentative automatique dans ${sec} s.`);

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.nextRetryAt = 0;
      if (this.manualDisconnect || !this.autoReconnect) return;
      if (this.status === 'connected' || this.status === 'connecting') return;
      this.connect({
        username: this.username, ...this.creds, autoReconnect: true, _retry: true,
      }).catch(err => {
        const msg = (err && err.message) || '';
        if (/Pseudo TikTok invalide/i.test(msg)) return;
        // Filet de sécurité : si l'échec n'a pas déjà reprogrammé un essai.
        if (!this.retryTimer && !this.manualDisconnect && this.autoReconnect) {
          this._scheduleRetry(retryKindForMessage(msg), msg || 'Connexion impossible.');
        }
      });
    }, delay);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  async disconnect() {
    this.manualDisconnect = true;
    this._wasReconnecting = false;
    this._connectSeq += 1;
    this._clearRetryTimer();
    this._clearStableTimer();
    this._connectedAt = 0;
    this.retryAttempt = 0;
    await this._teardown();
    this.username = '';
    this.roomId = '';
    this._setStatus('disconnected');
  }
}

module.exports = { TikTokManager, sanitizeUsername, normUser, normGift, mapTikTokError };
