'use strict';

// Clés Redis partagées entre le daemon (moteur du jeu) et le serveur Vercel.
// Tout l'état du jeu sur Vercel vit dans Redis pour être partagé entre les
// instances de fonctions (serverless) et le daemon.
const KEYS = {
  state: 'dtl:state',                 // dernier état publié { overlay, control }
  liveChannel: 'dtl:live',            // canal pub/sub : nouvel état publié
  cmdChannel: 'dtl:cmd',              // canal pub/sub : commandes vers le daemon
  replyPrefix: 'dtl:reply:',          // dtl:reply:<id> : réponse à une commande
  heartbeat: 'dtl:heartbeat',         // présence du daemon (TTL ~150 s)
  wantConnect: 'dtl:want-connect',    // '1' si le daemon doit se reconnecter à TikTok au démarrage
  settings: 'dtl:settings',           // réglages persistants (JSON)
  customLogos: 'dtl:custom-logos',    // logos personnalisés (JSON)
  leaderboards: 'dtl:leaderboards',   // classements + statistiques (JSON)
  blobPrefix: 'dtl:blob:',            // dtl:blob:<fichier> : images / sons importés
};

module.exports = { KEYS };
