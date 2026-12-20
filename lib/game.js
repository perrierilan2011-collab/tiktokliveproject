'use strict';

const EventEmitter = require('events');
const { normalize, clamp } = require('./util');
const { tierForDiamonds } = require('./sounds');
const { blockFromBlur, clampBlur } = require('./pixel');

const CHAT_FEED_MAX = 40;
const IS_SERVERLESS = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_REGION);

// Graine par défaut : sur Vercel, toutes les instances fraîchement démarrées
// doivent tirer les mêmes logos pour une même manche (horloge murale commune).
function defaultLogoSeed() {
  if (IS_SERVERLESS) return 'dtl-' + Math.floor(Date.now() / 86400000);
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

const STOP_WORDS = new Set(`
a ai aie as a-t on avons avez ont avait avait ete etre suis es est sommes etes sont serai sera seras seront
c ca ce cet cette ces cela ceci ca cest cst ct j je jai me m te t se s moi toi lui eux nous vous ils elles
le la les l un une des de du d au aux a et ou mais donc or ni car que qu qui quoi dont ou quand comment pourquoi
mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs
pense penser pensez dis dit dire sais sait savoir reponse answer guess devine deviner trouve trouver logo logoo marque brand
trop tres vraiment super mega facile difficile fort incroyable gg bravo wp bien joue jouer stp svp please pls
amis chat live tiktok serieux franchement honnete bah ben euh heu ah oh eh hey salut bonjour coucou slt bjr bonsoir
wsh wallah frr frere reuf bg premier premiere first vite rapide maintenant voila voici alors aussi
oui non pas nan yep yes no my is it the an of for and or this that its im am i
bonne nuit journee soiree les gars mec mecs fille les
`.split(/\s+/).filter(Boolean));

function tokensOf(str) {
  return normalize(str).split(' ').filter(Boolean);
}

/** Distance d'édition (Levenshtein + transpositions de lettres voisines). */
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

/**
 * Compare deux noms en tolérant les petites fautes de frappe :
 * 1 faute (lettre oubliée/en trop, inversion, erreur) jusqu'à 6 lettres,
 * 2 fautes au-delà. La première lettre doit correspondre pour éviter les
 * faux positifs du type « Nike » / « Mike ». Les noms de moins de 4 lettres
 * restent en correspondance exacte.
 */
function fuzzyNameMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen < 4) return false;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen > 64) return false;
  if (a[0] !== b[0]) return false;
  const maxDist = maxLen <= 6 ? 1 : 2;
  if (Math.abs(a.length - b.length) > maxDist) return false;
  return editDistance(a, b) <= maxDist;
}

/** Compare deux listes de mots en tolérant fautes et ordre différent. */
function tokensFuzzyMatch(msgTokens, aliasTokens) {
  if (!msgTokens.length || msgTokens.length !== aliasTokens.length) return false;
  const used = new Array(msgTokens.length).fill(false);
  for (const at of aliasTokens) {
    let found = false;
    for (let i = 0; i < msgTokens.length; i++) {
      if (used[i]) continue;
      if (fuzzyNameMatch(msgTokens[i], at)) {
        used[i] = true;
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Vérifie si un commentaire correspond au logo (nom ou alias). */
function matchesLogo(comment, logo) {
  let text = String(comment || '').trim();
  if (!text) return false;
  text = text.replace(/^!(?:guess|devine|logo|reponse|answer|proposer?|trouve)\b[\s:,-]*/i, '');
  text = text.replace(/^@[A-Za-z0-9_.]+\s+/, '');
  const msgTokens = tokensOf(text);
  if (!msgTokens.length) return false;
  const msgNorm = msgTokens.join(' ');
  const msgCompact = msgTokens.join('');

  for (const alias of logo.aliases || []) {
    const aTokens = String(alias).split(' ').filter(Boolean).map(t => normalize(t)).filter(Boolean);
    if (!aTokens.length) continue;
    const aNorm = aTokens.join(' ');
    const aCompact = aTokens.join('');
    if (msgNorm === aNorm || msgCompact === aCompact) return true;
    // Tolérance aux petites fautes de frappe sur le nom complet.
    if (fuzzyNameMatch(msgCompact, aCompact)) return true;
    // Mots ignorés (stop words) : on les retire des deux côtés. Si l'alias
    // n'est composé que de mots courts classés « stop words » (ex. « M&M's »
    // = « m m s »), on les conserve pour ne pas perdre la comparaison.
    const aFiltered = aTokens.filter(t => !STOP_WORDS.has(t));
    let aCmp;
    let mCmp;
    if (aFiltered.length) {
      aCmp = aFiltered;
      mCmp = msgTokens.filter(t => !STOP_WORDS.has(t));
    } else {
      const aliasSet = new Set(aTokens);
      aCmp = aTokens;
      mCmp = msgTokens.filter(t => !STOP_WORDS.has(t) || aliasSet.has(t));
    }
    if (!mCmp.length) continue;
    if (mCmp.join(' ') === aCmp.join(' ') || mCmp.join('') === aCmp.join('')) return true;
    if (fuzzyNameMatch(mCmp.join(''), aCmp.join(''))) return true;
    if (tokensFuzzyMatch(mCmp, aCmp)) return true;
  }
  return false;
}

class Game extends EventEmitter {
  constructor({ logos, store }) {
    super();
    this.logos = logos;
    this.store = store;
    this.settings = store.settings;

    this.phase = 'idle'; // idle | playing | revealed
    this.round = 0;
    this.current = null;
    this.paused = false;
    this.progressBase = 0;
    this.anchorAt = 0;
    this.winner = null;
    this.revealReason = null;
    this.revealAt = null;
    this.nextAt = null;

    this.chatFeed = [];
    this.chatSeq = 0;
    this.giftBoard = new Map();
    this.guessBoard = new Map();
    this.lastGuess = new Map();
    // Joueurs ayant déjà trouvé la manche en cours (un seul score par manche).
    this.roundWinners = new Set();
    // Droit de choisir la musique (gagné avec un cadeau >= music.requestDiamonds)
    // et dernière demande de musique résolue (pour l'afficher sur l'overlay).
    this.musicPicks = new Map();
    this.activeMusicRequest = null;
    // Révision logique de l'état (horloge murale + compteur) : sert à fusionner
    // les snapshots entre plusieurs instances Vercel sans stockage partagé.
    this.rev = 0;
    // Graine de session : le logo de chaque manche en dépend (tirage déterministe).
    this.logoSeed = defaultLogoSeed();
    this.stats = {
      viewers: 0, likes: 0, giftEvents: 0, diamonds: 0,
      rounds: 0, guesses: 0, correctGuesses: 0,
    };
    this.saveTimer = null;

    this._loadBoards();
  }

  // ── Persistance ───────────────────────────────────────────────────────────
  _loadBoards() {
    const saved = this.store.loadLeaderboards();
    if (!saved || typeof saved !== 'object') return;
    for (const e of Array.isArray(saved.giftBoard) ? saved.giftBoard : []) {
      if (e && e.key) this.giftBoard.set(e.key, e);
    }
    for (const e of Array.isArray(saved.guessBoard) ? saved.guessBoard : []) {
      if (e && e.key) this.guessBoard.set(e.key, e);
    }
    if (saved.stats && typeof saved.stats === 'object') {
      for (const k of ['giftEvents', 'diamonds', 'rounds', 'guesses', 'correctGuesses']) {
        if (Number.isFinite(saved.stats[k])) this.stats[k] = saved.stats[k];
      }
    }
  }

  _scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.store.saveLeaderboards({
        giftBoard: [...this.giftBoard.values()],
        guessBoard: [...this.guessBoard.values()],
        stats: { ...this.stats },
        savedAt: Date.now(),
      });
    }, 600);
  }

  /** Incrémente la révision logique (ancrée sur l'heure murale). */
  bumpRev(now = Date.now()) {
    const candidate = Math.floor(now) * 1000 + Math.floor(Math.random() * 1000);
    this.rev = Math.max((Number(this.rev) || 0) + 1, candidate);
    return this.rev;
  }

  /** Nouvel identifiant de message de chat unique entre plusieurs instances. */
  nextChatId(prefix) {
    this.chatSeq += 1;
    const salt = Math.floor(Math.random() * 46656).toString(36);
    return prefix + Math.floor(Date.now()).toString(36) + '-' + (this.chatSeq % 100000).toString(36) + salt;
  }

  /**
   * Démarre une manche d'amorçage déterministe sur une instance Vercel froide.
   * La révision reste à 0 : un état d'amorçage ne doit jamais écraser une
   * session établie (dont la révision est ancrée sur l'horloge murale).
   */
  bootstrap(startAt) {
    if (this.current || this.round > 0) return this.current;
    const logo = typeof this.logos.forRound === 'function'
      ? this.logos.forRound(this.logoSeed, 0)
      : this.logos.drawNext();
    if (!logo) return null;
    const now = Date.now();
    this.round = 1;
    this.stats.rounds = Math.max(1, Number(this.stats.rounds) || 0);
    this.phase = 'playing';
    this.current = logo;
    this.paused = false;
    this.progressBase = 0;
    this.anchorAt = Number.isFinite(Number(startAt)) ? Number(startAt) : Math.floor(now / 1000) * 1000;
    this.winner = null;
    this.revealReason = null;
    this.revealAt = null;
    this.nextAt = null;
    this.lastGuess.clear();
    this.roundWinners.clear();
    return logo;
  }

  /** Snapshot compact et sans secret de l'état du jeu (synchronisation multi-instances). */
  exportSnapshot() {
    return {
      rev: this.rev,
      logoSeed: this.logoSeed,
      bootstrap: this.rev === 0,
      phase: this.phase,
      round: this.round,
      current: this.current ? {
        id: this.current.id,
        cat: this.current.cat || '',
        ...(this.phase === 'revealed' ? { name: this.current.name } : {}),
      } : null,
      paused: !!this.paused,
      progressBase: this.progressBase,
      anchorAt: this.anchorAt,
      winner: this.winner ? { ...this.winner } : null,
      roundWinners: [...this.roundWinners],
      revealReason: this.revealReason,
      revealAt: this.revealAt,
      nextAt: this.nextAt,
      chatFeed: this.chatFeed.slice(-CHAT_FEED_MAX).map(m => ({ ...m })),
      chatSeq: this.chatSeq,
      giftBoard: [...this.giftBoard.values()].map(e => ({ ...e })),
      guessBoard: [...this.guessBoard.values()].map(e => ({ ...e })),
      musicPicks: [...this.musicPicks.values()].map(e => ({ ...e })),
      activeMusicRequest: this.activeMusicRequest ? { ...this.activeMusicRequest } : null,
      stats: { ...this.stats },
    };
  }

  /**
   * Adopte le snapshot d'une autre instance s'il est plus récent. En cas
   * d'égalité sur un état d'amorçage (rev 0), converge vers l'horloge la plus
   * ancienne (déterministe, donc sans oscillation).
   */
  importSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return false;
    const rev = Math.max(0, Math.floor(Number(snap.rev) || 0));
    if (rev < this.rev) return false;
    if (rev === this.rev) {
      if (!(rev === 0 && this.rev === 0)) return false;
      const myAnchor = Number(this.anchorAt) || Infinity;
      const snapAnchor = Number(snap.anchorAt) || Infinity;
      if (!(snapAnchor < myAnchor)) return false;
    }
    this.rev = rev;
    if (typeof snap.logoSeed === 'string' && snap.logoSeed.trim()) {
      this.logoSeed = snap.logoSeed.trim().slice(0, 80);
    }
    this.phase = snap.phase === 'playing' || snap.phase === 'revealed' || snap.phase === 'idle'
      ? snap.phase
      : this.phase;
    this.round = Math.max(0, Math.floor(Number(snap.round) || 0));
    const curSnap = snap.current && typeof snap.current === 'object' ? snap.current : null;
    const curId = curSnap && curSnap.id ? String(curSnap.id) : '';
    if (curId) {
      let logo = this.logos.getLogo(curId);
      if (!logo && typeof this.logos.forRound === 'function') {
        const cand = this.logos.forRound(this.logoSeed, Math.max(0, this.round - 1));
        if (cand && cand.id === curId) logo = cand;
      }
      if (!logo) {
        logo = {
          id: curId,
          name: curSnap && typeof curSnap.name === 'string' && curSnap.name ? curSnap.name : curId,
          domain: '',
          cat: curSnap && typeof curSnap.cat === 'string' ? curSnap.cat : 'Divers',
          aliases: [],
          custom: true,
          imageUrl: '',
        };
      }
      this.current = logo;
    } else {
      this.current = null;
    }
    this.paused = !!snap.paused;
    this.progressBase = Math.max(0, Math.min(1, Number(snap.progressBase) || 0));
    this.anchorAt = Number.isFinite(Number(snap.anchorAt)) ? Number(snap.anchorAt) : 0;
    this.winner = snap.winner && typeof snap.winner === 'object' ? { ...snap.winner } : null;
    this.roundWinners = new Set(Array.isArray(snap.roundWinners) ? snap.roundWinners.map(String) : []);
    this.revealReason = typeof snap.revealReason === 'string' ? snap.revealReason : null;
    this.revealAt = snap.revealAt != null && Number.isFinite(Number(snap.revealAt)) ? Number(snap.revealAt) : null;
    this.nextAt = snap.nextAt != null && Number.isFinite(Number(snap.nextAt)) ? Number(snap.nextAt) : null;
    if (Array.isArray(snap.chatFeed)) {
      this.chatFeed = snap.chatFeed
        .filter(m => m && typeof m === 'object')
        .slice(-CHAT_FEED_MAX)
        .map(m => ({ ...m }));
    }
    if (Number.isFinite(Number(snap.chatSeq))) this.chatSeq = Math.max(this.chatSeq, Math.floor(Number(snap.chatSeq)));
    if (Array.isArray(snap.giftBoard)) {
      this.giftBoard = new Map();
      for (const e of snap.giftBoard) if (e && e.key) this.giftBoard.set(String(e.key), { ...e });
    }
    if (Array.isArray(snap.guessBoard)) {
      this.guessBoard = new Map();
      for (const e of snap.guessBoard) if (e && e.key) this.guessBoard.set(String(e.key), { ...e });
    }
    if (Array.isArray(snap.musicPicks)) {
      this.musicPicks = new Map();
      for (const e of snap.musicPicks) if (e && e.key) this.musicPicks.set(String(e.key), { ...e });
    }
    this.activeMusicRequest = snap.activeMusicRequest && typeof snap.activeMusicRequest === 'object'
      ? { ...snap.activeMusicRequest }
      : null;
    if (snap.stats && typeof snap.stats === 'object') {
      for (const k of ['viewers', 'likes', 'giftEvents', 'diamonds', 'rounds', 'guesses', 'correctGuesses']) {
        if (Number.isFinite(Number(snap.stats[k]))) this.stats[k] = Number(snap.stats[k]);
      }
    }
    this.lastGuess.clear();
    return true;
  }

  /** Enregistre immédiatement les classements si une sauvegarde est en attente. */
  flushSaves() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.store.saveLeaderboards({
      giftBoard: [...this.giftBoard.values()],
      guessBoard: [...this.guessBoard.values()],
      stats: { ...this.stats },
      savedAt: Date.now(),
    });
  }

  // ── Progression / pixelisation ────────────────────────────────────────────
  nextDelayMs() {
    return Math.max(2, Number(this.settings.nextDelay) || 6) * 1000;
  }

  progress(now = Date.now()) {
    if (!this.current) return 0;
    if (this.phase === 'revealed') return 1;
    const dur = Math.max(5, Number(this.settings.roundDuration) || 75) * 1000;
    const elapsed = this.paused ? 0 : Math.max(0, now - this.anchorAt);
    return clamp(this.progressBase + elapsed / dur, 0, 1);
  }

  startBlock() {
    return blockFromBlur(this.settings.startBlur);
  }

  blockSize(p) {
    if (this.phase === 'revealed' || p >= 0.999) return 1;
    const start = this.startBlock();
    return Math.max(1, 1 + Math.round((start - 1) * (1 - p)));
  }

  reanchor() {
    if (!this.current || this.phase !== 'playing') return;
    const now = Date.now();
    if (!this.paused) {
      this.progressBase = this.progress(now);
      this.anchorAt = now;
    }
  }

  // ── Boucle de jeu ─────────────────────────────────────────────────────────
  tick(now = Date.now()) {
    const durMs = Math.max(5, Number(this.settings.roundDuration) || 75) * 1000;
    const cycleMs = durMs + this.nextDelayMs();
    let changed = false;
    if (this.phase === 'playing' && this.current) {
      const p = this.progress(now);
      if (p >= 1) {
        // Fin du temps de recherche : le logo est affiché en clair, avec le
        // premier joueur à l'avoir trouvé (les autres ont pu chercher jusqu'au bout).
        if (!this.revealAt) {
          // Instant exact de fin de révélation (identique sur toutes les instances).
          const remain = Math.max(0, 1 - (Number(this.progressBase) || 0));
          this.revealAt = this.paused ? now : Math.round((Number(this.anchorAt) || now) + remain * durMs);
        }
        this.phase = 'revealed';
        this.paused = false;
        this.progressBase = 1;
        if (!this.revealReason) this.revealReason = 'timeout';
        changed = true;
        this.emit('event', {
          type: 'reveal',
          reason: this.revealReason,
          answer: { name: this.current.name },
          winner: this.winner ? { ...this.winner } : null,
        });
        if (this.settings.autoNext) {
          if (!this.nextAt) { this.nextAt = this.revealAt + this.nextDelayMs(); changed = true; }
          else if (now >= this.nextAt) {
            const due = this.nextAt;
            this.nextRound(now - due > cycleMs ? now : due);
            return true;
          }
        } else if (this.nextAt) {
          this.nextAt = null; changed = true;
        }
      }
    } else if (this.phase === 'revealed' && this.settings.autoNext) {
      if (!this.nextAt) {
        this.nextAt = (Number(this.revealAt) || now) + this.nextDelayMs();
        changed = true;
      } else if (now >= this.nextAt) {
        const due = this.nextAt;
        this.nextRound(now - due > cycleMs ? now : due);
        return true;
      }
    } else if (this.phase === 'revealed' && !this.settings.autoNext && this.nextAt) {
      this.nextAt = null; changed = true;
    }
    if (changed) {
      // Révision ancrée sur l'instant logique de la transition (et non sur
      // l'heure de traitement) : une instance qui rattrape un vieux snapshot
      // ne peut pas dépasser une session plus récente.
      const revAt = Number.isFinite(Number(this.revealAt)) ? Math.min(now, Number(this.revealAt)) : now;
      this.bumpRev(revAt);
      this.emit('change');
    }
    return changed;
  }

  /**
   * Réinitialise le jeu en direct : repart sur une manche vierge (logo #1),
   * annule pause / révélation / trouveur et remet les boutons du studio dans
   * un état utilisable. Les classements et crédits musique sont conservés.
   */
  resetLive() {
    const now = Date.now();
    this.paused = false;
    this.phase = 'idle';
    this.round = 0;
    this.current = null;
    this.progressBase = 0;
    this.anchorAt = 0;
    this.winner = null;
    this.revealReason = null;
    this.revealAt = null;
    this.nextAt = null;
    this.lastGuess.clear();
    this.roundWinners.clear();
    this.stats.rounds = 0;
    this.pushSystem('♻️ Jeu réinitialisé : nouveau logo #1.');
    return this.nextRound(now);
  }

  nextRound(startAt) {
    const nextNumber = this.round + 1;
    const logo = typeof this.logos.forRound === 'function'
      ? this.logos.forRound(this.logoSeed, nextNumber - 1)
      : this.logos.drawNext();
    if (!logo) { this.phase = 'idle'; this.current = null; return null; }
    const now = Date.now();
    this.round = nextNumber;
    this.stats.rounds += 1;
    this.phase = 'playing';
    this.current = logo;
    this.paused = false;
    this.progressBase = 0;
    // Démarrage à l'instant prévu (et non à l'heure de traitement de la requête)
    // pour que la progression soit identique sur toutes les instances.
    this.anchorAt = Number.isFinite(Number(startAt)) ? Number(startAt) : now;
    this.winner = null;
    this.revealReason = null;
    this.revealAt = null;
    this.nextAt = null;
    this.lastGuess.clear();
    this.roundWinners.clear();
    this.bumpRev(Number.isFinite(Number(startAt)) ? Math.min(now, Number(startAt)) : now);

    this.pushSystem('🎯 Nouveau logo ! Écris ta réponse dans le chat.');
    this.emit('event', { type: 'newRound', round: this.round, logo: { id: logo.id, imageUrl: `/api/logo-image/${encodeURIComponent(logo.id)}` } });
    this.emit('change');
    this._scheduleSave();
    return logo;
  }

  setPaused(paused) {
    if (!this.current || this.phase !== 'playing') return false;
    const next = paused == null ? !this.paused : !!paused;
    if (next === this.paused) return this.paused;
    const now = Date.now();
    if (next) {
      this.progressBase = this.progress(now);
      this.paused = true;
    } else {
      this.paused = false;
      this.anchorAt = now;
    }
    this.bumpRev(now);
    this.emit('change');
    return this.paused;
  }

  revealManual() {
    if (!this.current) return false;
    if (this.phase === 'revealed') return true;
    const now = Date.now();
    this.phase = 'revealed';
    this.paused = false;
    this.progressBase = 1;
    this.anchorAt = now;
    this.revealAt = now;
    // On conserve le premier joueur à avoir trouvé (s'il y en a un).
    this.revealReason = 'manual';
    this.nextAt = this.settings.autoNext ? now + this.nextDelayMs() : null;
    this.bumpRev(now);
    this.emit('event', {
      type: 'reveal',
      reason: 'manual',
      answer: { name: this.current.name },
      winner: this.winner ? { ...this.winner } : null,
    });
    this.emit('change');
    return true;
  }

  // ── Chat / devinettes ─────────────────────────────────────────────────────
  pushChat(message) {
    this.chatFeed.push(message);
    if (this.chatFeed.length > CHAT_FEED_MAX) this.chatFeed.splice(0, this.chatFeed.length - CHAT_FEED_MAX);
  }

  pushSystem(text) {
    this.pushChat({
      id: this.nextChatId('s'),
      system: true,
      text,
      ts: Date.now(),
      user: { uniqueId: 'system', nickname: 'Live', avatar: '' },
    });
  }

  makeUser(user) {
    const u = user && typeof user === 'object' ? user : {};
    const uniqueId = String(u.uniqueId || u.displayId || u.userId || u.nickname || 'viewer').replace(/^@/, '');
    const userId = String(u.userId || u.id || uniqueId);
    return {
      key: (userId || uniqueId).toLowerCase(),
      uniqueId,
      userId,
      nickname: String(u.nickname || uniqueId),
      avatar: typeof u.avatar === 'string' ? u.avatar : '',
    };
  }

  handleChat({ user, comment, source = 'tiktok' }) {
    const u = this.makeUser(user);
    const text = String(comment == null ? '' : comment).trim().slice(0, 300);
    if (!text) return { correct: false };
    const now = Date.now();
    const entry = {
      id: this.nextChatId('c'),
      system: false,
      user: { uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar },
      text,
      correct: false,
      ts: now,
      source,
    };

    // Un viewer qui a gagné le droit de choisir la musique (cadeau >= seuil)
    // voit son prochain message interprété comme le choix du titre à jouer.
    const musicCfgChat = (this.settings && this.settings.music) || {};
    const musicOnChat = musicCfgChat.enabled !== false && Number(musicCfgChat.requestDiamonds) > 0;
    const musicPick = this.musicPicks.get(u.key);
    if (musicPick && Number(musicPick.credits) > 0 && musicOnChat) {
      musicPick.credits = Number(musicPick.credits) - 1;
      if (musicPick.credits <= 0) this.musicPicks.delete(u.key);
      else { musicPick.updatedAt = now; this.musicPicks.set(u.key, musicPick); }
      entry.musicPick = true;
      this.pushChat(entry);
      const requestId = 'mr' + now.toString(36) + Math.random().toString(36).slice(2, 6);
      this.pushSystem(`🎵 @${u.nickname} a choisi sa musique…`);
      this.bumpRev(now);
      this.emit('event', {
        type: 'musicRequest',
        requestId,
        key: u.key,
        user: { uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar },
        query: text,
        creditsLeft: Math.max(0, musicPick.credits),
      });
      this.emit('change');
      return { correct: false, points: 0, ignored: false, musicRequest: true, requestId };
    }

    let correct = false;
    let points = 0;
    let ignored = false;

    if (this.phase === 'playing' && this.current && !this.paused) {
      // anti-spam : même message du même joueur dans les 3 dernières secondes
      const prev = this.lastGuess.get(u.key);
      if (prev && prev.text === normalize(text) && now - prev.ts < 3000) {
        ignored = true;
      } else {
        this.lastGuess.set(u.key, { text: normalize(text), ts: now });
        this.stats.guesses += 1;
        if (matchesLogo(text, this.current)) {
          correct = true;
          entry.correct = true;
          // Une bonne réponse ne révèle PAS le logo : les autres joueurs
          // continuent de chercher jusqu'à la fin du temps. On mémorise
          // seulement le premier joueur à avoir trouvé.
          if (this.roundWinners.has(u.key)) {
            this.pushChat(entry);
            this.bumpRev(now);
            this.emit('change');
            return { correct: true, points: 0, first: false, alreadyFound: true };
          }
          const p = this.progress(now);
          points = Math.round(100 + (1 - p) * 100);
          const isFirst = !this.winner;
          if (isFirst) {
            this.winner = {
              uniqueId: u.uniqueId,
              nickname: u.nickname,
              avatar: u.avatar,
              points,
              progress: Math.round(p * 100),
              at: now,
            };
          }
          this.roundWinners.add(u.key);
          this.stats.correctGuesses += 1;
          const prevEntry = this.guessBoard.get(u.key) || {
            key: u.key, uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar, points: 0, wins: 0, updatedAt: now,
          };
          prevEntry.uniqueId = u.uniqueId;
          prevEntry.nickname = u.nickname;
          prevEntry.avatar = u.avatar || prevEntry.avatar;
          prevEntry.points = (prevEntry.points || 0) + points;
          prevEntry.wins = (prevEntry.wins || 0) + 1;
          prevEntry.updatedAt = now;
          this.guessBoard.set(u.key, prevEntry);

          entry.points = points;
          this.pushChat(entry);
          // Message système sans le nom du logo pour ne pas divulguer la réponse.
          this.pushSystem(isFirst
            ? `🥇 @${u.nickname} a trouvé en premier ! +${points} pts`
            : `🎯 @${u.nickname} a trouvé aussi ! +${points} pts`);
          this.bumpRev(now);
          this.emit('event', {
            type: 'found',
            first: isFirst,
            user: { uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar },
            points,
          });
          this.emit('change');
          this._scheduleSave();
          return { correct: true, points, first: isFirst };
        }
      }
    }

    this.pushChat(entry);
    this.bumpRev(now);
    this.emit('change');
    return { correct, points, ignored };
  }

  // ── Cadeaux ───────────────────────────────────────────────────────────────
  handleGift({ user, giftName, diamonds, count = 1, giftId = '' }) {
    const u = this.makeUser(user);
    const now = Date.now();
    const unit = Math.max(0, Number(diamonds) || 0);
    const repeat = Math.max(1, Math.min(10000, Math.round(Number(count) || 1)));
    const total = unit * repeat;
    const tier = tierForDiamonds(total);
    const name = String(giftName || 'Cadeau').slice(0, 60);

    this.stats.giftEvents += 1;
    this.stats.diamonds += total;

    const prev = this.giftBoard.get(u.key) || {
      key: u.key, uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar, diamonds: 0, gifts: 0, lastGift: '', updatedAt: now,
    };
    prev.uniqueId = u.uniqueId;
    prev.nickname = u.nickname;
    prev.avatar = u.avatar || prev.avatar;
    prev.diamonds = (prev.diamonds || 0) + total;
    prev.gifts = (prev.gifts || 0) + repeat;
    prev.lastGift = name;
    prev.updatedAt = now;
    this.giftBoard.set(u.key, prev);

    // Cadeau d'au moins N pièces : le prochain message du viewer choisit la musique.
    const musicCfg = (this.settings && this.settings.music) || {};
    const threshold = Math.max(0, Math.round(Number(musicCfg.requestDiamonds) || 0));
    const musicOn = musicCfg.enabled !== false;
    let musicPickEarned = false;
    let musicPickCredits = 0;
    if (threshold > 0 && total >= threshold && musicOn) {
      const prevPick = this.musicPicks.get(u.key) || {
        key: u.key, uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar,
        credits: 0, diamonds: 0, earnedAt: now, updatedAt: now, lastGift: '',
      };
      prevPick.uniqueId = u.uniqueId;
      prevPick.nickname = u.nickname;
      prevPick.avatar = u.avatar || prevPick.avatar;
      prevPick.credits = Math.min(5, (Number(prevPick.credits) || 0) + 1);
      prevPick.diamonds = (prevPick.diamonds || 0) + total;
      prevPick.lastGift = name;
      prevPick.earnedAt = now;
      prevPick.updatedAt = now;
      this.musicPicks.set(u.key, prevPick);
      musicPickEarned = true;
      musicPickCredits = prevPick.credits;
      this.pushSystem(`🎵 @${u.nickname} a gagné le droit de choisir la musique : écris le nom du titre dans ton prochain message !`);
    }

    this.emit('event', {
      type: 'gift',
      user: { uniqueId: u.uniqueId, nickname: u.nickname, avatar: u.avatar },
      giftName: name,
      giftId,
      count: repeat,
      diamonds: unit,
      totalDiamonds: total,
      tier,
      musicPickEarned,
      musicPickCredits,
      musicPickThreshold: threshold,
    });
    this.bumpRev(now);
    this.emit('change');
    this._scheduleSave();
    return { total, tier, musicPickEarned, musicPickCredits };
  }

  /** Enregistre la dernière demande de musique (résolue côté serveur). */
  setActiveMusicRequest(request) {
    this.activeMusicRequest = request && typeof request === 'object' ? { ...request } : null;
    this.bumpRev();
    this.emit('change');
  }

  /**
   * Rend le crédit de choix de musique quand le titre demandé est introuvable
   * (la musique en cours continue et le viewer peut réessayer).
   */
  refundMusicPick(key, user) {
    const k = String(key || '').toLowerCase();
    if (!k) return 0;
    const u = user && typeof user === 'object' ? user : {};
    const now = Date.now();
    const prev = this.musicPicks.get(k) || {
      key: k,
      uniqueId: String(u.uniqueId || ''),
      nickname: String(u.nickname || u.uniqueId || 'viewer'),
      avatar: typeof u.avatar === 'string' ? u.avatar : '',
      credits: 0, diamonds: 0, earnedAt: now, updatedAt: now, lastGift: '',
    };
    prev.credits = Math.min(5, (Number(prev.credits) || 0) + 1);
    prev.updatedAt = now;
    this.musicPicks.set(k, prev);
    this.bumpRev(now);
    this.emit('change');
    return prev.credits;
  }

  handleLike(count = 1) {
    this.stats.likes += Math.max(0, Number(count) || 0);
    this.bumpRev();
  }

  setViewers(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (Number.isFinite(v)) {
      this.stats.viewers = v;
      this.bumpRev();
    }
  }

  // ── Classements ───────────────────────────────────────────────────────────
  topGiftBoard(limit = 10) {
    return [...this.giftBoard.values()]
      .sort((a, b) => (b.diamonds - a.diamonds) || (b.gifts - a.gifts) || (a.updatedAt - b.updatedAt))
      .slice(0, limit)
      .map(e => ({
        uniqueId: e.uniqueId, nickname: e.nickname, avatar: e.avatar,
        diamonds: e.diamonds, gifts: e.gifts, lastGift: e.lastGift,
      }));
  }

  topGuessBoard(limit = 10) {
    return [...this.guessBoard.values()]
      .sort((a, b) => (b.points - a.points) || (b.wins - a.wins) || (a.updatedAt - b.updatedAt))
      .slice(0, limit)
      .map(e => ({
        uniqueId: e.uniqueId, nickname: e.nickname, avatar: e.avatar,
        points: e.points, wins: e.wins,
      }));
  }

  resetLeaderboard(which = 'all') {
    const now = Date.now();
    if (which === 'gifts' || which === 'all') {
      this.giftBoard.clear();
      this.stats.giftEvents = 0;
      this.stats.diamonds = 0;
    }
    if (which === 'guesses' || which === 'all') {
      this.guessBoard.clear();
      this.stats.guesses = 0;
      this.stats.correctGuesses = 0;
    }
    if (which === 'stats' || which === 'all') {
      this.stats.viewers = 0;
      this.stats.likes = 0;
      this.stats.rounds = 0;
    }
    if (which === 'all') {
      this.musicPicks.clear();
      this.activeMusicRequest = null;
    }
    this.pushSystem(which === 'gifts' ? '♻️ Classement des cadeaux réinitialisé.' : which === 'guesses' ? '♻️ Classement des devineurs réinitialisé.' : '♻️ Classements réinitialisés.');
    this.bumpRev(now);
    this.emit('change');
    this._scheduleSave();
    return true;
  }

  // ── État envoyé aux clients ───────────────────────────────────────────────
  getGameState(role = 'public') {
    const now = Date.now();
    const p = this.progress(now);
    const isControl = role === 'control';
    const showAnswer = isControl || this.phase === 'revealed';
    const cur = this.current;
    return {
      phase: this.phase,
      paused: this.paused,
      round: this.round,
      rev: this.rev,
      progress: Math.round(p * 1000) / 1000,
      block: this.blockSize(p),
      // horloge de progression : permet aux clients de calculer la progression
      // en temps réel entre deux snapshots (Vercel : snapshots moins fréquents)
      clock: {
        anchorAt: this.anchorAt,
        progressBase: Math.round(this.progressBase * 100000) / 100000,
        roundDurationMs: Math.max(5, Number(this.settings.roundDuration) || 75) * 1000,
        startBlur: clampBlur(this.settings.startBlur),
        startBlock: this.startBlock(),
        paused: !!this.paused,
      },
      nextAt: this.nextAt,
      revealReason: this.revealReason,
      winner: this.winner ? { ...this.winner } : null,
      current: cur ? {
        id: cur.id,
        imageUrl: `/api/logo-image/${encodeURIComponent(cur.id)}`,
        // la catégorie est un indice toujours visible ; le nom n'apparaît qu'une fois révélé
        cat: cur.cat,
        ...(showAnswer ? { name: cur.name, domain: cur.domain } : {}),
        ...(isControl ? { aliases: cur.aliases } : {}),
      } : null,
      giftBoard: this.topGiftBoard(10),
      guessBoard: this.topGuessBoard(Math.max(1, Math.min(10, Math.round(Number(this.settings.guessBoardSize) || 10)))),
      chat: this.chatFeed.slice(-30),
      musicPicks: [...this.musicPicks.values()]
        .filter(p => p && Number(p.credits) > 0)
        .sort((a, b) => (b.earnedAt || 0) - (a.earnedAt || 0))
        .slice(0, 10)
        .map(p => ({
          uniqueId: p.uniqueId, nickname: p.nickname, avatar: p.avatar,
          credits: p.credits, earnedAt: p.earnedAt, lastGift: p.lastGift,
        })),
      activeMusicRequest: this.activeMusicRequest ? { ...this.activeMusicRequest } : null,
      stats: { ...this.stats },
      serverNow: now,
    };
  }
}

module.exports = { Game, matchesLogo, STOP_WORDS };
