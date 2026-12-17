# 🎯 Devine le Logo LIVE

Le jeu de devinettes de logos pour tes **lives TikTok** : les spectateurs devinent des logos qui se **dé-pixelisent progressivement** dans le chat, les **cadeaux accélèrent la révélation** et déclenchent des **alertes animées avec sons**, et tout s'affiche dans un **overlay vertical 1080 × 1920** prêt à coller dans **TikTok LIVE Studio** (ou OBS).

Interface, messages et documentation en français. Les sons par défaut sont synthétisés : aucun fichier externe n'est nécessaire pour démarrer.

---

## ✨ Fonctionnalités

- **Chat TikTok LIVE connecté** : le serveur se connecte au live de ton pseudo (`tiktok-live-connector`) et lit les messages en temps réel. Les bonnes réponses sont détectées automatiquement (majuscules, accents, ponctuation, alias et réponses alternatives acceptés).
- **Dé-pixelisation progressive** : le logo démarre très pixelisé (rendu pixel art via canvas, sans flou) puis devient net petit à petit. Durée, pixelisation de départ, délai entre les logos et enchaînement automatique sont réglables.
- **Cadeaux & alertes sons** : chaque cadeau déclenche une alerte animée (couleur, halo, confettis selon le palier) et un son. 4 paliers : petit (1–9 💎), moyen (10–49 💎), gros (50–199 💎), légendaire (200 💎 et +). Les cadeaux font aussi avancer la révélation (bonus par diamant réglable).
- **Classements en direct** : Top cadeaux (diamants) et Top devineurs (points) affichés sur l'overlay et dans le studio, persistés dans `data/leaderboards.json`.
- **Sons personnalisables** : sons synthétisés inclus (Web Audio), ou **lien MyInstant** (page ou `.mp3` direct, résolu automatiquement), ou **upload de fichier audio** (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max) par palier et pour la bonne réponse.
- **Logos à l'infini** : **322 marques** incluses (170 avec logo vectoriel Simple Icons, les autres via favicon Google / icône du site, avec placeholder de secours), tirage aléatoire **sans répétition**, et **logos personnalisés illimités** (image fichier ou URL + réponses acceptées).
- **Overlay 1080 × 1920** : header LIVE, carte logo, barre de révélation, bannière gagnant, top cadeaux, top devineurs, chat, alertes cadeaux, confettis. Fond dégradé néon ou **transparent** (pour se superposer à ta caméra dans OBS / LIVE Studio).
- **Studio de contrôle** : connexion TikTok, aperçu du logo en cours **avec la réponse** (visible par toi seul), boutons Nouveau logo / Révéler / Pause, réglages, sons, classements, **simulateur** (faux cadeaux, faux messages, bouton « envoyer la bonne réponse ») pour tout tester sans être en live.
- **Page d'accueil** vitrine avec démo animée et guide de lancement.

---

## 🚀 Démarrage rapide

**Prérequis :** [Node.js](https://nodejs.org/) **20 ou plus** (requis par `tiktok-live-connector` 2.6) et npm.

```bash
npm install
npm start
```

Puis ouvre :

| Page | URL locale | Rôle |
| --- | --- | --- |
| Accueil | `http://localhost:3000/` | Présentation + guide |
| Studio de contrôle | `http://localhost:3000/control` | **C'est ici que tu pilotes le live** |
| Overlay LIVE | `http://localhost:3000/overlay` | À afficher dans TikTok LIVE Studio / OBS (1080 × 1920) |

Le jeu démarre automatiquement avec un premier logo. Les réglages, classements et logos personnalisés sont enregistrés dans `data/` (ignoré par git).

Pour le développement : `npm run dev` (redémarrage automatique avec `node --watch`).

---

## 🎬 Lancer ton live en 3 étapes

1. **Connecte ton pseudo TikTok** dans le studio (`/control`) pendant que ton live est lancé, puis clique sur **Connecter**. Le chat, les cadeaux et les likes arrivent automatiquement dans le jeu.
2. **Colle le lien de l'overlay dans TikTok LIVE Studio** : *Ajouter une source* → **Lien** → colle l'URL de l'overlay → résolution personnalisée **1080 × 1920** → **son activé**.
   - Alternative OBS : *Source* → *Navigateur*, URL de l'overlay, largeur `1080`, hauteur `1920`.
3. **C'est parti !** Les viewers écrivent leurs réponses dans le chat, les cadeaux accélèrent la révélation et déclenchent les alertes. Le premier à trouver marque des points (plus il trouve tôt, plus il gagne de points).

> 💡 **Ne pas ouvrir `public/index.html` directement** (double-clic, Live Server, aperçu statique) : ce n'est pas un site statique, les boutons « Ouvrir le studio » et « Voir l'overlay » ont besoin du serveur Node. Lance toujours `npm start` puis passe par `http://localhost:3000`. Si la page est ouverte sans le serveur, un bandeau d'alerte s'affiche désormais et les liens ne mènent plus à une page introuvable.

> ⚠️ **TikTok LIVE Studio exige un lien HTTPS public** : `http://localhost:3000/overlay` ne fonctionnera pas dans LIVE Studio sur une autre machine ni depuis leurs serveurs. Deux solutions :
> - **Héberger le site** en HTTPS (Render, Railway, VPS avec Caddy/Nginx + Let's Encrypt, etc. — voir [Déploiement](#-déploiement)),
> - ou **ouvrir un tunnel HTTPS** vers ton PC : [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (`cloudflared tunnel --url http://localhost:3000`) ou `ngrok http 3000`, puis utiliser l'URL `https://…/overlay` fournie. Le studio et l'overlay doivent pointer vers **le même serveur** (même instance) pour partager l'état du jeu.

Le bouton **« Copier le lien overlay »** du studio copie automatiquement l'URL de l'overlay correspondant à l'adresse depuis laquelle tu as ouvert le studio (si tu ouvres le studio via l'URL HTTPS publique, c'est cette URL qui est copiée).

---

## ⚙️ Fonctionnement du jeu

| Réglage | Défaut | Description |
| --- | --- | --- |
| Durée de révélation | `75 s` | Temps pour passer du logo très pixelisé au logo net (15–300 s). |
| Délai avant le logo suivant | `6 s` | Durée d'affichage de la réponse / du gagnant avant le logo suivant. |
| Enchaînement automatique | activé | Passe seul au logo suivant après le délai. Désactivé : mode manuel (bouton « Nouveau logo »). |
| Bonus par diamant | `0,25 %` | Chaque diamant d'un cadeau ajoute ce pourcentage de révélation (ex. 100 💎 = +25 %). |
| Pixelisation de départ | `40 px` | Taille de départ des « pixels » (plus c'est élevé, plus le logo est difficile à deviner). |
| Fond de l'overlay | dégradé néon | Ou **transparent** pour incruster l'overlay sur ta caméra. |
| Afficher le chat / Top cadeaux / Top devineurs | activés | Masquent ou affichent les panneaux sur l'overlay. |
| Volume général | `85 %` | Volume maître des sons de l'overlay. |

**Score d'une bonne réponse :** `100 + (1 − progression) × 100` points, arrondi. Autrement dit, une réponse trouvée au tout début (progression ≈ 0) rapporte ~200 points, une réponse quand le logo est presque net rapporte ~100 points. Le premier à trouver déclenche la phase « révélé », affiche la bannière gagnant, joue le son de victoire et lance les confettis.

**Anti-spam :** un même message identique renvoyé par un joueur dans les 3 dernières secondes est ignoré. Les mots vides courants (« je pense que c'est… », « le logo », etc.) sont retirés avant comparaison, et les alias de chaque marque sont acceptés (ex. `mcdo` pour McDonald's, `yt` pour YouTube, `ps5` pour PlayStation).

Le jeu est **piloté par le serveur** : l'overlay ne reçoit jamais le nom de la marque tant que la phase n'est pas « révélé » (il reçoit seulement l'image, la catégorie comme indice et la progression). L'overlay et le studio se synchronisent par WebSocket (`/ws?role=overlay|control`).

---

## 🔊 Sons & alertes cadeaux

Par défaut, chaque palier utilise un **son synthétisé** (Web Audio) — rien à installer :

| Palier | Diamants | Alerte | Son par défaut |
| --- | --- | --- | --- |
| Petit cadeau | 1 – 9 💎 | Bleu cyan | Petit « pop » cristallin |
| Cadeau moyen | 10 – 49 💎 | Violet | Arpège montant |
| Gros cadeau | 50 – 199 💎 | Rose / orange | Whoosh + accord + sub |
| Cadeau légendaire | 200 💎 et + | Or | Fanfare épique + confettis + flash |
| Bonne réponse | — | — | Fanfare de victoire + confettis |

Pour personnaliser un son dans le studio, section **Sons & alertes cadeaux** :

- **Lien MyInstant** : colle l'URL d'une page `myinstants.com/instant/...` ou d'un `.mp3` direct puis clique sur **OK**. Le serveur extrait automatiquement le fichier `.mp3` de la page et l'enregistre dans les réglages.
- **Fichier** : importe ton propre son (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max). Il est stocké dans `data/sounds/` et servi par `/sounds/...`.
- **↺** : revient au son synthétisé par défaut.
- **▶ Tester** : écoute le son résolu depuis le studio.
- **Volume général** : curseur maître (0–100 %).

Les sons distants sont relus via un proxy serveur (`/api/sound-proxy`) pour éviter les blocages CORS / mixed-content et sont mis en cache temporairement (30 min, 16 entrées max). En cas d'échec de lecture d'un fichier ou d'un lien, le son synthétisé correspondant est joué en secours.

> 💡 Dans TikTok LIVE Studio / OBS, pense à **activer le son de la source** (Lien / Navigateur). Les navigateurs bloquent parfois la lecture automatique avant la première interaction : le studio de contrôle débloque l'audio dès qu'on clique dedans ; pour l'overlay, LIVE Studio / OBS autorise généralement la lecture automatique.

---

## 🖼️ Logos

- **322 marques incluses** dans `lib/brands.js` (streaming, TV, cinéma, réseaux sociaux, tech, gaming, mode, sport, auto, food, banques, énergie, espace, etc.), avec pour chacune un domaine, une catégorie et des alias de réponses.
- **Résolution des images** (dans l'ordre) :
  1. logo vectoriel **Simple Icons** coloré (170 marques couvertes) ;
  2. **favicon Google** (`s2/favicons?domain=…&sz=256`) sinon **icône du site** (`apple-touch-icon` / icône déclarée) ;
  3. **placeholder SVG** coloré avec l'initiale (jamais de logo manquant).
- **Cache disque** dans `data/cache/logos/` (14 jours pour les favicons, 7 jours pour les logos perso par URL). Un **préchauffage en arrière-plan** récupère progressivement les images des marques sans logo Simple Icons au démarrage (désactivable avec `NO_PREWARM=1`).
- **Tirage sans répétition** : les logos sont piochés dans un « sac » mélangé ; on ne retombe pas sur le même logo avant d'avoir tout parcouru (et jamais deux fois de suite le même).
- **Logos personnalisés** : dans le studio, ajoute un **nom**, des **réponses alternatives** (séparées par des virgules) et une **image** (fichier png/jpg/webp/gif/svg ou URL `https://…`). Ils rejoignent immédiatement le tirage et sont stockés dans `data/custom-logos.json`, `data/uploads/` et `data/cache/logos/`. Suppression en un clic dans la liste.

> Les marques et logos affichés appartiennent à leurs propriétaires respectifs ; ce projet est un outil de divertissement non officiel.

---

## 🧪 Tester sans être en live

Le studio contient une section **« Tester sans être en live »** :

- **Cadeau de test** : presets prêts à l'emploi (Petit 5 💎, Moyen 25 💎, Gros 150 💎, Légendaire 500 💎) ou champs personnalisés (pseudo, cadeau, diamants, quantité). Tu vois l'alerte, le son, les confettis, la mise à jour du Top cadeaux et la progression qui saute.
- **Message de test** : envoie un message dans le chat (il apparaît dans le fil et peut être une bonne réponse) ou clique sur **« Envoyer la bonne réponse »** (utilise la réponse en cours, visible uniquement dans le studio).
- Les boutons du studio (**Nouveau logo**, **Révéler**, **Pause / Reprendre**) pilotent le jeu en direct.

---

## 🔌 API HTTP (résumé)

Toutes les réponses sont en JSON. Les erreurs renvoient `{ "error": "message en français" }` avec un code 4xx/5xx.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Vérification de vie `{ ok: true }` |
| `GET` | `/api/state?role=control\|overlay` | État complet du jeu (réponse masquée pour `overlay` avant révélation ; champs supplémentaires pour `control`) |
| `POST` | `/api/connect` | `{ username, apiKey?, sessionId?, ttTargetIdc?, autoReconnect? }` — connexion au live TikTok |
| `POST` | `/api/disconnect` | Déconnexion TikTok |
| `POST` | `/api/game/next` | Lance un nouveau logo |
| `POST` | `/api/game/reveal` | Révèle la réponse manuellement |
| `POST` | `/api/game/pause` | `{ paused?: boolean }` — met en pause / reprend (sans argument : bascule) |
| `POST` | `/api/settings` | Met à jour un ou plusieurs réglages (`roundDuration`, `nextDelay`, `autoNext`, `boostPerDiamond`, `startPixel`, `showChat`, `showGiftBoard`, `showGuessBoard`, `background`, `masterVolume`, `tiktok.*`) |
| `POST` | `/api/leaderboards/reset` | `{ which: 'gifts' \| 'guesses' \| 'stats' \| 'all' }` |
| `POST` | `/api/simulate/guess` | `{ username, message }` — simule un message de chat |
| `POST` | `/api/simulate/gift` | `{ username, giftName, diamonds, count }` — simule un cadeau |
| `GET` | `/api/logos` | Statistiques + logos personnalisés |
| `POST` | `/api/logos/custom` | `multipart/form-data` : `name`, `aliases`, `image` (fichier) ou `imageUrl` |
| `DELETE` | `/api/logos/custom/:id` | Supprime un logo personnalisé |
| `GET` | `/api/logo-image/:id` | Image du logo (SVG / PNG / ICO / placeholder) |
| `POST` | `/api/sounds/upload` | `multipart/form-data` : `target` (`tier0`…`tier3` ou `win`) + `audio` |
| `POST` | `/api/sounds/url` | `{ target, url }` — lien MyInstant ou `.mp3` direct (résolu côté serveur) |
| `POST` | `/api/sounds/reset` | `{ target }` — revient au son synthétisé |
| `GET` | `/api/resolve-sound?url=…` | Résout une URL MyInstant en URL mp3 directe |
| `GET` | `/api/sound-proxy?url=…` | Proxy audio avec cache mémoire |
| `WS` | `/ws?role=overlay\|control` | Messages `{ type: 'state', … }` (~400 ms et à chaque changement) et `{ type: 'event', event }` (`newRound`, `gift`, `winner`, `reveal`) |

---

## 💾 Données & persistance

Tout est stocké dans `data/` à la racine du projet (créé automatiquement, **ignoré par git**) :

```
data/
├── settings.json        # réglages (jeu, affichage, sons, TikTok)
├── custom-logos.json    # logos personnalisés ajoutés
├── leaderboards.json    # classements cadeaux / devineurs + statistiques
├── sounds/              # fichiers audio importés
├── uploads/             # images des logos personnalisés
└── cache/logos/         # cache disque des logos (favicons / icônes / logos URL)
```

> Les identifiants TikTok sensibles (clé API Euler Stream, cookie `sessionid`) sont enregistrés en clair dans `data/settings.json` sur ton serveur : ne partage pas ce dossier et ne le commit pas.

---

## ☁️ Déploiement

Le serveur est un simple processus Node.js (Express + WebSocket) qui écoute sur `process.env.PORT` (3000 par défaut). **Une seule instance** doit tourner (l'état du jeu et les WebSockets sont en mémoire) ; pour plusieurs viewers/overlays, ils se connectent tous à la même instance.

### Render (le plus simple)

Un blueprint [`render.yaml`](render.yaml) est fourni :

1. Pousse ce dépôt sur GitHub.
2. Sur [Render](https://render.com/) : **New** → **Blueprint** → sélectionne le dépôt. Render lit `render.yaml` et déploie le service Node.
3. Ouvre l'URL HTTPS fournie par Render (`https://ton-service.onrender.com/control`), connecte ton pseudo TikTok et colle `https://ton-service.onrender.com/overlay` dans TikTok LIVE Studio.

> Le plan gratuit de Render met le service en veille après inactivité (le premier chargement peut prendre ~50 s) et le disque est éphémère : réglages, classements et fichiers importés sont perdus à chaque redéploiement/redémarrage. Pour conserver `data/`, ajoute un **disque persistant** (plan payant) monté sur `/opt/render/project/src/data` (ou adapte le chemin de `DATA_DIR`), ou déploie sur un VPS avec Docker.

### Docker / VPS

```bash
docker build -t devine-le-logo .
docker run -d --name devine-le-logo -p 3000:3000 -v devine-le-logo-data:/app/data --restart unless-stopped devine-le-logo
```

Le `Dockerfile` fourni utilise Node 20 Alpine, installe les dépendances de production et déclare `/app/data` comme volume. Place ensuite un reverse proxy HTTPS devant (Caddy, Nginx + Let's Encrypt, Traefik…) pour obtenir une URL `https://…/overlay` acceptée par TikTok LIVE Studio. Les WebSockets doivent être autorisés par le proxy (`Upgrade` / `Connection`).

### Variables d'environnement

| Variable | Défaut | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port d'écoute HTTP/WebSocket |
| `NO_PREWARM` | — | `1` pour désactiver le préchauffage des logos au démarrage |

---

## 🛠️ Dépannage

| Problème | Solution |
| --- | --- |
| « La page n'existe pas » quand je clique sur les boutons | La page a été ouverte sans le serveur (fichier `public/index.html` en double-clic, Live Server, aperçu statique). Lance `npm start` dans le dossier du projet puis ouvre **`http://localhost:3000`**. Un bandeau d'aide s'affiche aussi directement dans la page si le serveur n'est pas détecté. |
| « Ce compte n'est pas en live actuellement » | Lance ton live TikTok **avant** de te connecter, vérifie le pseudo (sans `@`), puis reconnecte-toi. |
| « Limite de signatures TikTok atteinte » | Ajoute une **clé API Euler Stream** gratuite (compte sur [eulerstream.com](https://www.eulerstream.com/)) dans *Connexion TikTok LIVE → Options avancées*. |
| La connexion TikTok échoue ou se coupe | Vérifie ta connexion internet, laisse « Reconnexion automatique » cochée. En cas de blocage réseau, renseigne aussi les cookies `sessionid` / `tt-target-idc` (optionnels) dans les options avancées. |
| Le lien ne s'affiche pas dans TikTok LIVE Studio | L'URL doit être **HTTPS**, publique et accessible depuis la machine du live. `localhost` ne fonctionne pas dans le lecteur de LIVE Studio (utilise un tunnel ou un hébergement). Vérifie aussi la résolution personnalisée **1080 × 1920**. |
| Pas de son dans l'overlay | Active le son de la source *Lien* / *Navigateur* dans LIVE Studio / OBS, monte le **Volume général** dans le studio, clique sur **Tester** pour vérifier le palier. Sur un navigateur, clique une fois dans la page pour autoriser l'audio. |
| Un logo est un simple carré coloré avec une lettre | La marque n'a pas de logo Simple Icons et la récupération favicon/icône du site a échoué (site injoignable ou sans icône). Réessaie plus tard (cache 14 jours) ou ajoute l'image en logo personnalisé. |
| Le logo reste flou / pixelisé trop longtemps | Ajuste **Durée de révélation**, **Pixelisation de départ** et **Bonus par diamant** dans les réglages. |
| Le port 3000 est déjà utilisé | Lance avec `PORT=4000 npm start` (PowerShell : `$env:PORT=4000; npm start`). |
| L'overlay affiche « Reconnexion à l'overlay… » | Le serveur est arrêté ou redémarre ; l'overlay se reconnecte tout seul dès qu'il revient. |

---

## 🗂️ Structure du projet

```
├── server.js              # Express + WebSocket + toutes les routes API
├── lib/
│   ├── brands.js          # 322 marques (nom, domaine, catégorie, alias)
│   ├── logos.js           # registre, tirage sans répétition, images + cache, logos perso
│   ├── game.js            # moteur du jeu (phases, progression, réponses, classements, events)
│   ├── tiktok.js          # connexion TikTok LIVE (chat, cadeaux, likes, reconnexion)
│   ├── sounds.js          # paliers, résolution MyInstant, proxy audio
│   ├── store.js           # réglages + persistance dans data/
│   └── util.js            # utilitaires (normalisation, slug, fetch sécurisé anti-SSRF…)
├── public/
│   ├── index.html         # page d'accueil (démo animée, guide, FAQ)
│   ├── control.html       # studio de contrôle
│   ├── overlay.html       # overlay live 1080 × 1920
│   ├── css/               # landing.css, control.css, overlay.css
│   ├── js/                # pixel.js (rendu pixelisé), audio.js (sons), server-check.js (bannière si serveur absent), overlay.js, control.js, landing.js
│   └── favicon.svg
├── data/                  # généré à l'exécution (ignoré par git)
├── render.yaml            # blueprint Render
├── Dockerfile             # image Docker (Node 20 Alpine)
└── package.json
```

---

## ⚠️ Avertissements

- Projet **non officiel**, sans lien avec TikTok. Il s'appuie sur la bibliothèque open source `tiktok-live-connector` ; TikTok peut modifier son API à tout moment et limiter/restreindre les connexions. Utilise-le dans le respect des conditions d'utilisation de TikTok et des droits des marques.
- Les logos et marques affichés appartiennent à leurs propriétaires respectifs ; ils sont utilisés ici à des fins de jeu/divertissement.
- N'expose pas ton studio de contrôle publiquement sans protection : toute personne connaissant l'URL `/control` peut piloter le jeu et voir la réponse en cours. Si besoin, place une authentification (Basic Auth, Cloudflare Access, VPN…) devant `/control` et `/api/*` côté proxy.

## 📄 Licence

MIT
