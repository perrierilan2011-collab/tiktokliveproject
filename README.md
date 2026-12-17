# 🎯 Devine le Logo LIVE

Le jeu de devinettes de logos pour tes **lives TikTok** : les spectateurs devinent des logos qui se **dé-pixelisent progressivement** dans le chat, les **cadeaux accélèrent la révélation** et déclenchent des **alertes animées avec sons**, et tout s'affiche dans un **overlay vertical 1080 × 1920** prêt à coller dans **TikTok LIVE Studio** (ou OBS).

Interface, messages et documentation en français. Les sons par défaut sont synthétisés : aucun fichier externe n'est nécessaire pour démarrer.

> ⚡ **Déploiement le plus simple (recommandé) : Render** — un seul serveur Node fait tout (site, jeu, connexion TikTok, sauvegardes), **aucun stockage externe à configurer**. Clique sur [Deploy to Render](https://render.com/deploy?repo=https://github.com/perrierilan2011-collab/tiktokliveproject) ou suis [Déployer en 1 clic sur Render](#-déploiement-le-plus-simple-render). Le site et le studio restent identiques.
>
> ☁️ **Vercel** reste possible (fonction serverless + daemon + **Upstash for Redis** obligatoire) : voir [Déployer sur Vercel](#-déployer-sur-vercel-pas-à-pas). Sans Redis, le moteur du jeu ne tourne pas sur Vercel.

---

## ✨ Fonctionnalités

- **Chat TikTok LIVE connecté** : le serveur se connecte au live de ton pseudo (`tiktok-live-connector`) et lit les messages en temps réel. Les bonnes réponses sont détectées automatiquement (majuscules, accents, ponctuation, alias et réponses alternatives acceptés).
- **Dé-pixelisation progressive** : le logo démarre très pixelisé (rendu pixel art via canvas, sans flou) puis devient net petit à petit. Durée, pixelisation de départ, délai entre les logos et enchaînement automatique sont réglables.
- **Cadeaux & alertes sons** : chaque cadeau déclenche une alerte animée (couleur, halo, confettis selon le palier) et un son. 4 paliers : petit (1–9 💎), moyen (10–49 💎), gros (50–199 💎), légendaire (200 💎 et +). Les cadeaux font aussi avancer la révélation (bonus par diamant réglable).
- **Classements en direct** : Top cadeaux (diamants) et Top devineurs (points) affichés sur l'overlay et dans le studio. Persistés sur disque en local, dans Redis sur Vercel.
- **Sons personnalisables** : sons synthétisés inclus (Web Audio), ou **lien MyInstant** (page ou `.mp3` direct, résolu automatiquement), ou **upload de fichier audio** (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo max sur Vercel) par palier et pour la bonne réponse.
- **Logos à l'infini** : **322 marques** incluses (170 avec logo vectoriel Simple Icons, les autres via favicon Google / icône du site, avec placeholder de secours), tirage aléatoire **sans répétition**, et **logos personnalisés illimités** (image fichier ou URL + réponses acceptées).
- **Overlay 1080 × 1920** : header LIVE, carte logo, barre de révélation, bannière gagnant, top cadeaux, top devineurs, chat, alertes cadeaux, confettis. Fond dégradé néon ou **transparent** (pour se superposer à ta caméra dans OBS / LIVE Studio).
- **Studio de contrôle** : connexion TikTok, aperçu du logo en cours **avec la réponse** (visible par toi seul), boutons Nouveau logo / Révéler / Pause, réglages, sons, classements, **simulateur** (faux cadeaux, faux messages, bouton « envoyer la bonne réponse ») pour tout tester sans être en live.
- **Page d'accueil** vitrine avec démo animée et guide de lancement.
- **Mode local et mode Vercel** dans le même dépôt : `npm start` = serveur unique classique ; sur Vercel = fonction stateless + daemon + Redis.

---

## 🚀 Démarrage rapide en local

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

Le jeu démarre automatiquement avec un premier logo. Les réglages, classements et logos personnalisés sont enregistrés dans `data/` (ignoré par git). Le mode local ne nécessite **ni Redis ni compte Vercel**.

Pour le développement : `npm run dev` (redémarrage automatique avec `node --watch`).

---

## ⚡ Déploiement le plus simple : Render

Render héberge le serveur Node classique (le même qu'en local) avec une URL **HTTPS** automatique, sans Redis, sans daemon ni variables à créer :

1. Va sur [render.com](https://render.com/) → **New** → **Blueprint** (ou clique sur [Deploy to Render](https://render.com/deploy?repo=https://github.com/perrierilan2011-collab/tiktokliveproject)).
2. Sélectionne le dépôt GitHub `perrierilan2011-collab/tiktokliveproject`. Render lit [`render.yaml`](render.yaml) et propose le service **devine-le-logo-live** (plan gratuit).
3. Clique sur **Deploy** et attends la fin du build (~1–2 min).
4. Ouvre `https://ton-service.onrender.com/control`, connecte ton pseudo TikTok, et colle `https://ton-service.onrender.com/overlay` dans TikTok LIVE Studio (1080 × 1920, son activé).

> ⚠️ Plan gratuit Render : le service s'endort après ~15 min sans trafic (le premier chargement prend alors ~50 s ; ouvre l'overlay/le studio avant le live pour le réveiller) et le disque est éphémère : réglages, classements et fichiers importés sont perdus à chaque redéploiement/redémarrage. Pour les conserver, ajoute un disque persistant (plan payant) ou utilise Docker sur un VPS. Render n'utilise ni le daemon ni Redis : le serveur fait tout, comme en local.

---

## ☁️ Déployer sur Vercel, pas à pas

### Ce que fait l'architecture Vercel

Sur Vercel, une fonction serverless ne peut pas garder un jeu en mémoire ni une connexion TikTok ouverte. Le projet est donc découpé en deux :

1. **La fonction Vercel** (`server.js`, preset Express) sert les pages, les API et le WebSocket `/ws`. Elle est **stateless** : elle lit et écrit l'état dans Redis.
2. **Le daemon « engine »** (`daemon/`) tourne en continu dans un conteneur. Il possède le moteur du jeu, la connexion TikTok, les timers et publie l'état dans Redis (`dtl:state`) + sur le canal temps réel (`dtl:live`).
3. **Upstash for Redis** (intégration Marketplace Vercel) stocke l'état, les réglages, les classements, les logos/sons importés et transporte les commandes du studio vers le daemon.

Le studio et l'overlay parlent uniquement à la fonction Vercel : le daemon n'a **aucun trafic entrant** (pas de port public).

### Étapes dans le tableau de bord Vercel

1. **Pousse le dépôt sur GitHub** (branche `main`). C'est déjà fait pour ce projet.
2. Sur [vercel.com](https://vercel.com/) : **Add New… → Project**, importe le dépôt GitHub, laisse la **racine du projet** à la racine du dépôt et le framework **Express** (détecté automatiquement). Déploie.
3. Dans le projet Vercel : onglet **Storage** (ou **Marketplace**) → **Upstash for Redis** → installe l'offre gratuite, crée la base et **connecte-la au projet** (le « Connection Name » par défaut, ex. `STORAGE`, préfixe les variables en `STORAGE_REDIS_URL` / `STORAGE_KV_URL`, ce que le code gère automatiquement). Les variables TCP `REDIS_URL` et `KV_URL` sont ajoutées automatiquement (les variables REST seules ne suffisent pas au daemon).
4. **Redéploie en Production** (`Deployments` → `…` → `Redeploy`, ou un nouveau commit). C'est obligatoire : les variables Redis ne sont prises en compte qu'au déploiement suivant, et **les daemons ne tournent qu'en production** (pas en preview, pas avec `vercel dev`).
5. Ouvre `https://ton-projet.vercel.app/control` : la page doit afficher le studio, le premier logo et la pastille « TikTok déconnecté » sans bandeau d'erreur.
6. Lance ton live TikTok, puis dans le studio : saisis ton **pseudo sans le @**, clique sur **Connecter**. Le chat et les cadeaux arrivent dans le jeu. Le daemon se reconnecte automatiquement au live après un redémarrage/redéploiement (réglage « Reconnexion automatique »).
7. Dans TikTok LIVE Studio : *Ajouter une source* → **Lien** → colle `https://ton-projet.vercel.app/overlay` → résolution **1080 × 1920** → **son activé**. (OBS : source *Navigateur*, largeur 1080, hauteur 1920.)

> 💡 Le bouton **« Copier le lien overlay »** du studio copie l'URL de l'overlay correspondant à l'adresse utilisée pour ouvrir le studio. Ouvre donc le studio via l'URL de production Vercel.

### À savoir avant de déployer

- **Un seul daemon** : garde `"instances": { "iad1": 1 }` dans `vercel.json`. Deux instances posséderaient chacune un jeu et une connexion TikTok différents et publieraient des états contradictoires. Pour arrêter le daemon sans supprimer la config, mets la valeur à `0` et redéploie en production.
- **Région** : le daemon est configuré en `iad1` (Washington) par défaut. Pour être plus proche de toi, remplace par `cdg1` (Paris) dans `vercel.json`, choisis une base Upstash dans la même région, et vérifie la région des fonctions dans les réglages du projet Vercel.
- **Quotas du plan Hobby** :
  - Daemons : 5 h de CPU actif et **420 GB-h de mémoire provisionnée par mois** pour l'équipe. Un daemon de 1 Gi consomme 24 GB-h par jour : il peut tourner **environ 17,5 jours 24/7** dans le quota gratuit, moins s'il tourne seulement pendant les lives (largement suffisant pour quelques lives par semaine). Une fois le quota atteint, les daemons sont arrêtés jusqu'au mois suivant (UTC) : passe au plan Pro si tu veux du 24/7.
  - Upstash gratuit : ~**500 000 commandes/mois** et 250 Mo. Le daemon publie l'état au maximum ~2 fois par seconde pendant l'activité (2 commandes Redis par publication), avec un heartbeat 2 fois par minute ; les lives occasionnels passent sans problème. Un live 24/7 épuiserait le quota.
- **Taille des fichiers sur Vercel** : la plateforme limite le corps des requêtes à 4,5 Mo ; l'appli accepte donc **4 Mo** par image/son (8 Mo en local). Les fichiers importés vont dans Redis (`dtl:blob:*`) et le disque local `/tmp` des fonctions/daemon est éphémère.
- **WebSockets** : une connexion Vercel Functions est coupée au bout de **300 s** maximum. L'overlay et le studio se reconnectent discrètement (sans rechargement, badge affiché seulement après ~2,5 s hors ligne) ; l'état est interpolé localement entre deux messages pour une barre de progression fluide.
- **Sécurité** : `/control` est public par défaut. Toute personne connaissant l'URL peut piloter le jeu et voir la réponse. Protège `/control` et `/api/*` (Basic Auth, Cloudflare Access, mot de passe côté proxy…) si nécessaire. Les identifiants TikTok (clé API Euler Stream, cookie `sessionid`) sont stockés dans Redis via les réglages : ne partage pas la base ni les variables d'environnement.

### Variables d'environnement

| Variable | Défaut | Description |
| --- | --- | --- |
| `REDIS_URL` ou `KV_URL` | — | **Obligatoire sur Vercel.** URL TCP Redis (`rediss://…`) fournie par l'intégration Upstash for Redis. Si tu donnes un **Connection Name** dans le dialogue Vercel (ex. `STORAGE`), les variables sont préfixées (`STORAGE_REDIS_URL`, `STORAGE_KV_URL`…) : c'est géré automatiquement. Les variables REST seules ne suffisent pas. |
| `PORT` | `3000` | Port d'écoute HTTP/WebSocket (local et Docker). |
| `NO_PREWARM` | — | `1` pour désactiver le préchauffage des logos au démarrage. |
| `DATA_DIR` | `data/` (local) / `$TMPDIR/dtl-data` (Vercel) | Dossier des fichiers temporaires/caches. La persistance réelle sur Vercel est Redis. |
| `APP_MODE` | détecté | `local` ou `vercel` pour forcer le mode (utile pour tester la fonction Vercel sur ta machine). |
| `VERCEL`, `VERCEL_ENV` | fournies par Vercel | Détection automatique du mode serverless. |

---

## 🎬 Lancer ton live en 3 étapes

1. **Connecte ton pseudo TikTok** dans le studio (`/control`) pendant que ton live est lancé, puis clique sur **Connecter**. Le chat, les cadeaux et les likes arrivent automatiquement dans le jeu.
2. **Colle le lien de l'overlay dans TikTok LIVE Studio** : *Ajouter une source* → **Lien** → colle l'URL de l'overlay → résolution personnalisée **1080 × 1920** → **son activé**.
   - Alternative OBS : *Source* → *Navigateur*, URL de l'overlay, largeur `1080`, hauteur `1920`.
3. **C'est parti !** Les viewers écrivent leurs réponses dans le chat, les cadeaux accélèrent la révélation et déclenchent les alertes. Le premier à trouver marque des points (plus il trouve tôt, plus il gagne de points).

> 💡 **Ne pas ouvrir `public/index.html` directement** (double-clic, Live Server, aperçu statique) : ce n'est pas un site statique. Lance toujours `npm start` en local, ou passe par l'URL Vercel. Si la page est ouverte sans serveur, un bandeau d'aide s'affiche et les liens ne mènent plus à une page introuvable.

> ⚠️ **TikTok LIVE Studio exige un lien HTTPS public** : `http://localhost:3000/overlay` ne fonctionnera pas dans LIVE Studio sur une autre machine ni depuis leurs serveurs. Utilise l'URL Vercel (`https://…/overlay`), un hébergement HTTPS (Render, VPS…) ou un tunnel HTTPS (Cloudflare Tunnel, ngrok). Le studio et l'overlay doivent pointer vers **le même déploiement** pour partager l'état du jeu.

---

## ⚙️ Fonctionnement du jeu

| Réglage | Défaut | Description |
| --- | --- | --- |
| Durée de révélation | `75 s` | Temps pour passer du logo très pixelisé au logo net (15–600 s). |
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

En local, l'overlay reçoit un état ~toutes les 400 ms. Sur Vercel, le daemon publie au maximum ~2 fois par seconde (moins de commandes Redis), et les clients **interpolent la progression** entre deux snapshots grâce au champ `clock` (`anchorAt`, `progressBase`, `boost`, `roundDurationMs`, `startPixel`, `paused`).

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
- **Fichier** : importe ton propre son (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo sur Vercel). En local il est stocké dans `data/sounds/` ; sur Vercel il est stocké dans Redis et servi par `/sounds/...`.
- **↺** : revient au son synthétisé par défaut.
- **▶ Tester** : écoute le son résolu depuis le studio.
- **Volume général** : curseur maître (0–100 %).

Les sons distants sont relus via un proxy serveur (`/api/sound-proxy`) pour éviter les blocages CORS / mixed-content et sont mis en cache temporairement (30 min, 16 entrées max). En cas d'échec de lecture d'un fichier ou d'un lien, le son synthétisé correspondant est joué en secours.

> 💡 Dans TikTok LIVE Studio / OBS, pense à **activer le son de la source** (Lien / Navigateur). Les navigateurs bloquent parfois la lecture automatique avant la première interaction : le studio de contrôle débloque l'audio dès qu'on clique dedans ; pour l'overlay, LIVE Studio / OBS autorise généralement la lecture automatique.

---

## 🖼️ Logos

- **322 marques incluses** dans `daemon/lib/brands.js` (streaming, TV, cinéma, réseaux sociaux, tech, gaming, mode, sport, auto, food, banques, énergie, espace, etc.), avec pour chacune un domaine, une catégorie et des alias de réponses.
- **Résolution des images** (dans l'ordre) :
  1. logo vectoriel **Simple Icons** coloré (170 marques couvertes) ;
  2. **favicon Google** (`s2/favicons?domain=…&sz=256`) sinon **icône du site** (`apple-touch-icon` / icône déclarée) ;
  3. **placeholder SVG** coloré avec l'initiale (jamais de logo manquant).
- **Cache** : en local, cache disque dans `data/cache/logos/` (14 jours pour les favicons, 7 jours pour les logos perso par URL). Sur Vercel, le cache est écrit dans `/tmp` (éphémère, propre à chaque instance de fonction) ; le navigateur met aussi les images en cache 24 h. Un **préchauffage en arrière-plan** récupère progressivement les images des marques sans logo Simple Icons au démarrage en local (désactivable avec `NO_PREWARM=1`) ; il n'est pas lancé sur Vercel.
- **Tirage sans répétition** : les logos sont piochés dans un « sac » mélangé ; on ne retombe pas sur le même logo avant d'avoir tout parcouru (et jamais deux fois de suite le même).
- **Logos personnalisés** : dans le studio, ajoute un **nom**, des **réponses alternatives** (séparées par des virgules) et une **image** (fichier png/jpg/webp/gif/svg ou URL `https://…`). Ils rejoignent immédiatement le tirage. En local : `data/custom-logos.json` + `data/uploads/` ; sur Vercel : Redis (`dtl:custom-logos`, `dtl:blob:*`). Suppression en un clic dans la liste.

> Les marques et logos affichés appartiennent à leurs propriétaires respectifs ; ce projet est un outil de divertissement non officiel.

---

## 🧪 Tester sans être en live

Le studio contient une section **« Tester sans être en live »** :

- **Cadeau de test** : presets prêts à l'emploi (Petit 5 💎, Moyen 25 💎, Gros 150 💎, Légendaire 500 💎) ou champs personnalisés (pseudo, cadeau, diamants, quantité). Tu vois l'alerte, le son, les confettis, la mise à jour du Top cadeaux et la progression qui saute.
- **Message de test** : envoie un message dans le chat (il apparaît dans le fil et peut être une bonne réponse) ou clique sur **« Envoyer la bonne réponse »** (utilise la réponse en cours, visible uniquement dans le studio).
- Les boutons du studio (**Nouveau logo**, **Révéler**, **Pause / Reprendre**) pilotent le jeu en direct.

Sur Vercel, ces tests passent par le daemon et Redis : ils fonctionnent exactement comme en live, et permettent de vérifier que le daemon est bien en ligne avant de lancer le vrai live.

---

## 🔌 API HTTP (résumé)

Toutes les réponses sont en JSON. Les erreurs renvoient `{ "error": "message en français" }` avec un code 4xx/5xx. En mode Vercel, les actions renvoient **503** si Redis ou le daemon sont indisponibles, **504** si le daemon ne répond pas à temps.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, mode: 'local' }` en local ; sur Vercel : `{ ok: true, mode: 'vercel', redis: { configured, ok }, engine: { online, lastSeen, ageMs, region } }` |
| `GET` | `/api/state?role=control\|overlay` | État complet du jeu (réponse masquée pour `overlay` avant révélation ; champs supplémentaires pour `control`). Inclut `clock`, `events[]` et `serverNow`. |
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
| `WS` | `/ws?role=overlay\|control` | État initial à la connexion, puis `{ type: 'state', … }` à chaque publication et `{ type: 'event', event }` en local. Les événements sont aussi inclus dans `state.events[]` avec un identifiant `e1`, `e2`… pour la déduplication. |

---

## 💾 Données & persistance

### En local (mode `npm start`)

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

### Sur Vercel

Le disque est éphémère : les données vivent dans **Redis** (base Upstash) et le daemon les recharge au démarrage.

| Clé Redis | Contenu |
| --- | --- |
| `dtl:state` | Dernier état publié `{ overlay, control }` (snapshot JSON) |
| `dtl:live` | Canal pub/sub des nouveaux états (poussés vers les WebSockets) |
| `dtl:cmd` / `dtl:reply:<id>` | Commandes studio → daemon et réponses (TTL 60 s) |
| `dtl:heartbeat` | Présence du daemon (TTL 90 s, rafraîchi toutes les 30 s) |
| `dtl:want-connect` | `'1'` / `'0'` : reconnecter TikTok au redémarrage du daemon |
| `dtl:settings` | Réglages persistants |
| `dtl:custom-logos` | Registre des logos personnalisés |
| `dtl:leaderboards` | Classements + statistiques |
| `dtl:blob:<fichier>` | Images/sons importés (octets bruts) |

> Les identifiants TikTok sensibles (clé API Euler Stream, cookie `sessionid`) sont enregistrés en clair dans `dtl:settings` (Redis) ou `data/settings.json` en local : ne partage pas ces données et ne les commit pas.

---

## ☁️ Autres déploiements

### Render (mode local, sans Redis)

Un blueprint [`render.yaml`](render.yaml) est fourni pour le serveur Node classique :

1. Pousse ce dépôt sur GitHub.
2. Sur [Render](https://render.com/) : **New** → **Blueprint** → sélectionne le dépôt. Render lit `render.yaml` et déploie le service Node.
3. Ouvre l'URL HTTPS fournie par Render (`https://ton-service.onrender.com/control`), connecte ton pseudo TikTok et colle `https://ton-service.onrender.com/overlay` dans TikTok LIVE Studio.

> Le plan gratuit de Render met le service en veille après inactivité (le premier chargement peut prendre ~50 s) et le disque est éphémère : réglages, classements et fichiers importés sont perdus à chaque redéploiement/redémarrage. Pour conserver `data/`, ajoute un **disque persistant** (plan payant) monté sur `/opt/render/project/src/data` (ou adapte `DATA_DIR`), ou déploie sur un VPS avec Docker. Render n'utilise ni le daemon ni Redis : c'est le mode serveur unique, comme en local.

### Docker / VPS

```bash
docker build -t devine-le-logo .
docker run -d --name devine-le-logo -p 3000:3000 -v devine-le-logo-data:/app/data --restart unless-stopped devine-le-logo
```

Le `Dockerfile` fourni utilise Node 20 Alpine, installe les dépendances de production et déclare `/app/data` comme volume. Place ensuite un reverse proxy HTTPS devant (Caddy, Nginx + Let's Encrypt, Traefik…) pour obtenir une URL `https://…/overlay` acceptée par TikTok LIVE Studio. Les WebSockets doivent être autorisés par le proxy (`Upgrade` / `Connection`). C'est le mode serveur unique (sans Redis ni daemon).

### Tester le daemon et la fonction Vercel sur ta machine

Avec un Redis local (ou une base Upstash de test) :

```bash
# Terminal 1 : le daemon (moteur + TikTok)
cd daemon
npm ci
REDIS_URL=rediss://… npm start

# Terminal 2 : la fonction Express en mode Vercel
APP_MODE=vercel REDIS_URL=rediss://… PORT=3200 npm start
```

Ouvre `http://localhost:3200/control`. `vercel dev` ne lance pas les daemons : pour tester exactement comme en production, utilise Docker pour le daemon (`docker build -t dtl-engine daemon/ && docker run --env-file .env dtl-engine`).

---

## 🛠️ Dépannage

| Problème | Solution |
| --- | --- |
| Bandeau « Stockage Redis manquant » sur Vercel | Ajoute l'intégration **Upstash for Redis** au projet (Storage / Marketplace), vérifie que `REDIS_URL`/`KV_URL` existent en **Production**, puis **redéploie en production**. |
| Bandeau « Variables Redis incomplètes » | Seules les variables REST Upstash sont présentes. Le daemon a besoin de l'URL **TCP** (`REDIS_URL` ou `KV_URL`), normalement ajoutée par l'intégration Vercel. |
| Bandeau « Le moteur du jeu (daemon) n'est pas en ligne » | Vérifie que tu es sur l'URL de **production** (pas une preview), que le déploiement est terminé et que Redis répond. Regarde les **Logs** du daemon dans Vercel. Sur Hobby, le quota mensuel de daemon peut être atteint. |
| « Le moteur du jeu n'a pas répondu à temps » | Le daemon est surchargé, redémarre ou Redis est lent. Réessaie ; consulte les logs. |
| Une action répond 503 / l'overlay ne se met plus à jour | Redis ou le daemon est indisponible. La page affiche un bandeau ; clique sur **Réessayer** après avoir vérifié l'intégration et les logs. |
| « La page n'existe pas » quand je clique sur les boutons | La page a été ouverte sans serveur (fichier `public/index.html` en double-clic, Live Server, aperçu statique). Lance `npm start` puis ouvre **`http://localhost:3000`**, ou utilise l'URL Vercel de production. |
| « Ce compte n'est pas en live actuellement » | Lance ton live TikTok **avant** de te connecter, vérifie le pseudo (sans `@`), puis reconnecte-toi. |
| « Limite de signatures TikTok atteinte » | Ajoute une **clé API Euler Stream** gratuite (compte sur [eulerstream.com](https://www.eulerstream.com/)) dans *Connexion TikTok LIVE → Options avancées*. |
| La connexion TikTok échoue ou se coupe | Vérifie ta connexion internet, laisse « Reconnexion automatique » cochée. En cas de blocage réseau, renseigne aussi les cookies `sessionid` / `tt-target-idc` (optionnels) dans les options avancées. Le daemon se reconnecte tout seul après un redémarrage si la case est cochée. |
| Le lien ne s'affiche pas dans TikTok LIVE Studio | L'URL doit être **HTTPS**, publique et accessible depuis la machine du live. `localhost` ne fonctionne pas dans le lecteur de LIVE Studio (utilise Vercel, un tunnel ou un hébergement). Vérifie aussi la résolution personnalisée **1080 × 1920**. |
| Pas de son dans l'overlay | Active le son de la source *Lien* / *Navigateur* dans LIVE Studio / OBS, monte le **Volume général** dans le studio, clique sur **Tester** pour vérifier le palier. Sur un navigateur, clique une fois dans la page pour autoriser l'audio. |
| Upload refusé sur Vercel (« Fichier trop volumineux ») | La limite est de **4 Mo** sur Vercel (4,5 Mo de corps HTTP max). Compresse l'image ou le son, ou héberge-le derrière une URL (`imageUrl` / lien audio). |
| Un logo est un simple carré coloré avec une lettre | La marque n'a pas de logo Simple Icons et la récupération favicon/icône du site a échoué (site injoignable ou sans icône). Réessaie plus tard (cache 14 jours) ou ajoute l'image en logo personnalisé. |
| Le logo reste flou / pixelisé trop longtemps | Ajuste **Durée de révélation**, **Pixelisation de départ** et **Bonus par diamant** dans les réglages. |
| Le port 3000 est déjà utilisé | Lance avec `PORT=4000 npm start` (PowerShell : `$env:PORT=4000; npm start`). |
| L'overlay affiche « Reconnexion à l'overlay… » | Le serveur/daemon redémarre ou la connexion WebSocket a atteint 300 s (normal sur Vercel). La reconnexion est automatique et silencieuse ; le badge n'apparaît que si l'état tarde plus de ~2,5 s. |

---

## 🗂️ Structure du projet

```
├── server.js              # Express + WebSocket + API ; mode local complet ou fonction Vercel
├── cloud.js               # mode Vercel : Redis, commandes vers le daemon, heartbeat, blobs, santé
├── vercel.json            # fonction Express + daemon « engine » + redirections
├── daemon/
│   ├── runner.js          # daemon : moteur, TikTok, tick, publication Redis, commandes
│   ├── Dockerfile         # image du daemon (Node 22 slim, contexte daemon/)
│   ├── package.json       # dépendances propres au daemon
│   └── lib/
│       ├── brands.js      # 322 marques (nom, domaine, catégorie, alias)
│       ├── logos.js       # registre, tirage sans répétition, images + cache, logos perso
│       ├── game.js        # moteur du jeu (phases, progression, réponses, classements, events)
│       ├── tiktok.js      # connexion TikTok LIVE (chat, cadeaux, likes, reconnexion)
│       ├── sounds.js      # paliers, résolution MyInstant, proxy audio
│       ├── store.js       # réglages + persistance disque (local) ou Redis (Vercel)
│       ├── state.js       # construction de l'état client + interpolation (clock)
│       ├── event-log.js   # événements récents avec identifiants e1, e2…
│       ├── blobstore.js   # fichiers importés : disque local ou Redis
│       ├── redis.js       # clients ioredis (URL TCP, pub/sub)
│       ├── redis-keys.js  # noms des clés/canaux Redis
│       ├── usernames.js   # nettoyage du pseudo TikTok
│       └── util.js        # utilitaires (normalisation, slug, fetch sécurisé anti-SSRF…)
├── public/
│   ├── index.html         # page d'accueil (démo animée, guide, FAQ)
│   ├── control.html       # studio de contrôle
│   ├── overlay.html       # overlay live 1080 × 1920
│   ├── css/               # landing.css, control.css, overlay.css
│   ├── js/                # pixel.js, audio.js, server-check.js, overlay.js, control.js, landing.js
│   └── favicon.svg
├── data/                  # généré à l'exécution en local (ignoré par git)
├── render.yaml            # blueprint Render (mode serveur unique)
├── Dockerfile             # image Docker du serveur unique (Node 20 Alpine)
└── package.json
```

---

## ⚠️ Avertissements

- Projet **non officiel**, sans lien avec TikTok. Il s'appuie sur la bibliothèque open source `tiktok-live-connector` ; TikTok peut modifier son API à tout moment et limiter/restreindre les connexions. Utilise-le dans le respect des conditions d'utilisation de TikTok et des droits des marques.
- Les logos et marques affichés appartiennent à leurs propriétaires respectifs ; ils sont utilisés ici à des fins de jeu/divertissement.
- N'expose pas ton studio de contrôle publiquement sans protection : toute personne connaissant l'URL `/control` peut piloter le jeu et voir la réponse en cours. Si besoin, place une authentification (Basic Auth, Cloudflare Access, VPN…) devant `/control` et `/api/*` côté proxy.
- Les daemons Vercel sont en **Public Beta**, disponibles uniquement en production. Leur comportement et leurs quotas peuvent évoluer.

## 📄 Licence

MIT
