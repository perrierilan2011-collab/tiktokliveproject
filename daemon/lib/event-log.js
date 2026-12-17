'use strict';

// Journal court des événements du jeu (nouveau logo, cadeau, gagnant, révélation).
// Chaque événement reçoit un identifiant numérique croissant (e<timestamp><seq>)
// pour que les clients puissent dédupliquer et ne jamais rejouer une alerte.
// La base temporelle garantit que les identifiants restent croissants même si le
// daemon redémarre (sinon ils repartiraient à e1 et les clients les ignoreraient).

const DEFAULT_MAX_AGE_MS = 30000;
const DEFAULT_MAX_ITEMS = 40;

function seqOfEvent(evt) {
  if (!evt) return 0;
  if (Number.isFinite(evt._seq)) return evt._seq;
  const m = /^e(\d+)$/.exec(String(evt.id || ''));
  return m ? Number(m[1]) : 0;
}

class EventLog {
  constructor(opts = {}) {
    this.maxAgeMs = opts.maxAgeMs == null ? DEFAULT_MAX_AGE_MS : opts.maxAgeMs;
    this.maxItems = opts.maxItems == null ? DEFAULT_MAX_ITEMS : opts.maxItems;
    this.base = Date.now() * 1000;
    this.seq = 0;
    this.items = [];
  }

  push(event, now = Date.now()) {
    this.seq += 1;
    const entry = { ...event, id: 'e' + (this.base + this.seq), serverNow: now };
    this.items.push(entry);
    this._prune(now);
    return entry;
  }

  _prune(now = Date.now()) {
    while (this.items.length && now - (this.items[0].serverNow || 0) > this.maxAgeMs) this.items.shift();
    if (this.items.length > this.maxItems) this.items.splice(0, this.items.length - this.maxItems);
  }

  /** Événements récents (sans le champ interne _seq). */
  recent(now = Date.now()) {
    this._prune(now);
    return this.items.slice();
  }
}

module.exports = { EventLog, seqOfEvent };
