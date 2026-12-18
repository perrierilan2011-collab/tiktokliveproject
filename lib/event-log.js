'use strict';

// Journal court des événements du jeu (nouveau logo, cadeau, gagnant, révélation).
// Chaque événement reçoit un identifiant numérique croissant (e<timestamp><seq>)
// pour que les clients puissent dédupliquer et ne jamais rejouer une alerte.
// L'identifiant est ancré sur l'horloge murale (et non sur l'heure de démarrage
// de l'instance) pour rester croissant entre plusieurs instances Vercel.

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
    this.lastId = 0;
    this.seq = 0;
    this.items = [];
  }

  push(event, now = Date.now()) {
    this.seq += 1;
    const candidate = Math.floor(now) * 1000 + (Math.floor(Math.random() * 1000) + this.seq) % 1000;
    const numeric = Math.max(this.lastId + 1, candidate);
    this.lastId = numeric;
    const entry = { ...event, id: 'e' + numeric, serverNow: now };
    this.items.push(entry);
    this._prune(now);
    return entry;
  }

  /** Fusionne des événements venus d'une autre instance (snapshot client). */
  merge(list, now = Date.now()) {
    const arr = Array.isArray(list) ? list : [];
    const byId = new Map(this.items.map(e => [e.id, e]));
    let changed = false;
    for (const e of arr) {
      if (!e || typeof e !== 'object' || !e.id) continue;
      const num = seqOfEvent(e);
      if (num > this.lastId) this.lastId = num;
      if (!byId.has(e.id)) {
        this.items.push(e);
        byId.set(e.id, e);
        changed = true;
      }
    }
    if (changed) {
      this.items.sort((a, b) => seqOfEvent(a) - seqOfEvent(b));
    }
    this._prune(now);
    if (this.items.length > this.maxItems) this.items.splice(0, this.items.length - this.maxItems);
    return changed;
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
