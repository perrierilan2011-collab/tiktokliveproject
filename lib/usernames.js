'use strict';

/** Nettoie un pseudo TikTok (enlève @, URL de profil, caractères invalides). */
function sanitizeUsername(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  s = s.replace(/^https?:\/\/(www\.)?tiktok\.com\/@?/i, '').replace(/\/.*$/, '').replace(/^@+/, '').trim();
  return s.replace(/[^A-Za-z0-9._]/g, '');
}

module.exports = { sanitizeUsername };
