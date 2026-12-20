'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Chiffrement au repos des secrets TikTok (URL RTMP + clé de stream).
// La clé maître vient de CLOUD_SECRET, sinon un fichier local aléatoire
// (data/cloud/.master.key, chmod 600) est généré et n'est jamais exposé.
class SecretStore {
  constructor({ dataDir, secret }) {
    this.dataDir = dataDir;
    this.explicitSecret = secret != null ? String(secret) : '';
    this._key = null;
  }

  _keyPath() {
    return path.join(this.dataDir, '.master.key');
  }

  getKey() {
    if (this._key) return this._key;
    if (this.explicitSecret) {
      this._key = crypto.createHash('sha256').update(this.explicitSecret, 'utf8').digest();
      return this._key;
    }
    const file = this._keyPath();
    try {
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8').trim();
        const buf = Buffer.from(raw, 'base64');
        if (buf.length === 32) { this._key = buf; return this._key; }
      }
    } catch { /* régénère */ }
    const key = crypto.randomBytes(32);
    try {
      fs.writeFileSync(file, key.toString('base64'), { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch { /* Windows */ }
    } catch { /* stockage en mémoire si écriture impossible */ }
    this._key = key;
    return this._key;
  }

  encrypt(obj) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.getKey(), iv);
    const plain = Buffer.from(JSON.stringify(obj || {}), 'utf8');
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { v: 1, iv: iv.toString('base64'), tag: tag.toString('base64'), data: enc.toString('base64') };
  }

  decrypt(blob) {
    if (!blob || typeof blob !== 'object' || !blob.iv || !blob.tag || !blob.data) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.getKey(), Buffer.from(blob.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]);
      const obj = JSON.parse(plain.toString('utf8'));
      return obj && typeof obj === 'object' ? obj : null;
    } catch {
      return null;
    }
  }
}

module.exports = { SecretStore };
