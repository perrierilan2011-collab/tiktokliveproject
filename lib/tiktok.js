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

class TikTokManager extends EventEmitter {
  constructor() {
    super();
    this.conn = null;
    this.status = 'disconnected'; // disconnected | connecting | connected | error
    this.username = '';
    this.error = '';
    this.roomId = '';
    this.autoReconnect = true;
    this.creds = { apiKey: '', sessionId: '', ttTargetIdc: '' };
    this.manualDisconnect = false;
    this.retryTimer = null;
  }

  snapshot() {
    return {
      status: this.status,
      username: this.username,
      error: this.error,
      roomId: this.roomId,
      autoReconnect: this.autoReconnect,
    };
  }

  _setStatus(status, error = '') {
    this.status = status;
    this.error = error || '';
    this.emit('status', this.snapshot());
  }

  async connect({ username, apiKey = '', sessionId = '', ttTargetIdc = '', autoReconnect = true }) {
    const name = sanitizeUsername(username);
    if (!name) throw new Error('Pseudo TikTok manquant');

    this.manualDisconnect = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await this._teardown();

    this.username = name;
    this.autoReconnect = !!autoReconnect;
    this.creds = { apiKey: String(apiKey || '').trim(), sessionId: String(sessionId || '').trim(), ttTargetIdc: String(ttTargetIdc || '').trim() };
    this.roomId = '';
    this._setStatus('connecting');

    const envKey = String(process.env.SIGN_API_KEY || process.env.EULER_API_KEY || '').trim();
    const effectiveKey = this.creds.apiKey || envKey;

    const options = { processInitialData: false, enableExtendedGiftInfo: true };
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
      const { TikTokLiveConnection, SignConfig, createEulerClients } = lib;
      // Le SDK met en cache ses clients Euler Stream au premier appel : sans
      // réinitialisation, ajouter une clé API après un premier essai sans clé
      // n'était jamais pris en compte (401 « Anonymous access » à répétition).
      SignConfig.apiKey = effectiveKey || undefined;
      SignConfig.cachedInstances = undefined;
      options.apiClients = createEulerClients();
      conn = new TikTokLiveConnection(name, options);
    } catch (err) {
      const msg = mapTikTokError(err);
      this._setStatus('error', msg);
      const e = new Error(msg);
      e.cause = err;
      throw e;
    }
    this.conn = conn;
    this._wire(conn, lib);

    try {
      const state = await conn.connect();
      if (this.conn !== conn) return null;
      this.roomId = String((state && state.roomId) || conn.roomId || '');
      this._setStatus('connected');
      const v = extractViewers(state && state.roomInfo);
      if (v != null) this.emit('viewers', v);
      return state;
    } catch (err) {
      if (this.conn !== conn) return null;
      await this._teardown();
      const msg = mapTikTokError(err);
      this._setStatus('error', msg);
      const e = new Error(msg);
      e.cause = err;
      const noRetry = /pas en live actuellement|Impossible de trouver le live|Pseudo TikTok invalide|clé API Euler Stream/i.test(msg);
      if (this.autoReconnect && !noRetry) this._scheduleRetry();
      throw e;
    }
  }

  _wire(conn, lib) {
    const { WebcastEvent, ControlEvent } = lib || {};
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
      if (this.conn !== conn) return;
      this.conn = null;
      this._setStatus('disconnected', 'Le live TikTok est terminé.');
    });

    conn.on(ControlEvent.DISCONNECTED, () => {
      if (this.conn !== conn) return;
      this.conn = null;
      if (this.manualDisconnect) {
        this._setStatus('disconnected');
        return;
      }
      this._setStatus('disconnected', 'Connexion perdue avec TikTok.');
      if (this.autoReconnect) this._scheduleRetry();
    });

    conn.on(ControlEvent.ERROR, err => {
      if (this.conn !== conn) return;
      const detail = err && (err.info || err.message || (err.exception && err.exception.message));
      console.warn('[tiktok] erreur:', detail || String(err));
    });
  }

  _scheduleRetry() {
    if (this.manualDisconnect || !this.autoReconnect) return;
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.manualDisconnect || !this.autoReconnect) return;
      if (this.status === 'connected' || this.status === 'connecting') return;
      this.connect({
        username: this.username, ...this.creds, autoReconnect: true,
      }).catch(() => { this._scheduleRetry(); });
    }, 6000);
  }

  async _teardown() {
    const old = this.conn;
    this.conn = null;
    if (!old) return;
    try { old.removeAllListeners(); } catch { /* ignore */ }
    try {
      await Promise.race([
        Promise.resolve(old.disconnect()).catch(() => {}),
        new Promise(r => setTimeout(r, 2500)),
      ]);
    } catch { /* ignore */ }
  }

  async disconnect() {
    this.manualDisconnect = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    await this._teardown();
    this._setStatus('disconnected');
  }
}

module.exports = { TikTokManager, sanitizeUsername, normUser, normGift, mapTikTokError };
