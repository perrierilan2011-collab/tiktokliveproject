# 🎯 Devine le Logo LIVE

Le jeu de devinettes de logos pour tes **lives TikTok** : les spectateurs devinent des logos qui se **dé-pixelisent progressivement** dans le chat, les **cadeaux accélèrent la révélation** et déclenchent des **alertes animées avec sons**, et tout s'affiche dans un **overlay vertical 1080 × 1920** prêt à coller dans **TikTok LIVE Studio** (ou OBS).

Interface, messages et documentation en français. Les sons par défaut sont synthétisés : aucun fichier externe n'est nécessaire pour démarrer.

> ☁️ **Déployable sur Vercel sans aucun stockage externe** : pas de Redis, pas d'Upstash, pas de daemon ni de variable à créer. Le jeu, le studio, l'overlay et la connexion TikTok tournent dans une seule fonction Vercel (`server.js`). Voir [Déployer sur Vercel](#-déployer-sur-vercel).

---

## ✨ Fonctionnalités

- **Chat TikTok LIVE connecté** : le serveur se connecte au live de ton pseudo (`tiktok-live-connector`) et lit les messages en temps réel. Les bonnes réponses sont détectées automatiquement (majuscules, accents, ponctuation, alias et réponses alternatives acceptés).
- **Dé-pixelisation progressive** : le logo démarre plus ou moins pixelisé selon un **pourcentage de floutage initial (0–100 %)** puis devient net petit à petit. À 50 % le logo démarre en grille ~8×8 ; à 100 % en grille **4×4** (très très pixelisé, quasi impossible à deviner). Durée, floutage de départ, délai entre les logos et enchaînement automatique sont réglages dans le studio (avec raccourcis 25 / 50 / 75 / 100 %).
- **Cadeaux & alertes sons** : chaque cadeau déclenche une alerte animée (couleur, halo, confettis selon le palier) et un son. 4 paliers : petit (1–9 💎), moyen (10–49 💎), gros (50–199 💎), légendaire (200 💎 et +). Les cadeaux font aussi avancer la révélation (bonus par diamant réglable).
- **Classements en direct** : Top cadeaux (diamants) et Top devineurs (points) affichés sur l'overlay et dans le studio.
- **Sons personnalisables** : sons synthétisés inclus (Web Audio), ou **lien MyInstant** (page ou `.mp3` direct, résolu automatiquement), ou **upload de fichier audio** (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo max sur Vercel) par palier et pour la bonne réponse.
- **Musique de fond (playlist)** : colle un lien de **playlist YouTube / YouTube Music** (ou une vidéo YouTube) ou plusieurs **liens audio directs** (.mp3, flux radio…). La musique est lue en boucle dans l'overlay, avec **volume réglable en direct** (0–100 %), activation on/off et bouton **Écouter un aperçu** dans le studio.
- **Logos à l'infini** : **322 marques** incluses (170 avec logo vectoriel Simple Icons, les autres via favicon Google / icône du site, avec placeholder de secours), tirage aléatoire **sans répétition**, et **logos personnalisés illimités** (image fichier ou URL + réponses acceptées).
- **Overlay 1080 × 1920 très net** : header LIVE, carte logo, barre de révélation, bannière gagnant, top cadeaux, top devineurs, chat, alertes cadeaux, confettis. Le canvas du logo est rendu en **1440 × 1440** (logos vectoriels Simple Icons en grand format, icônes de site haute résolution privilégiées) pour une image bien plus nette dans TikTok LIVE Studio. Fond dégradé néon ou **transparent** (pour se superposer à ta caméra dans OBS / LIVE Studio).
- **Éditeur visuel de mise en page** : dans le studio, un aperçu live de l'overlay permet de **déplacer les blocs à la souris** (en-tête, titre, carte logo, bandeau gagnant, progression, classements, chat), de les **masquer/afficher**, de changer leur **taille** et de tout réinitialiser. Les positions sont enregistrées automatiquement et appliquées en direct.
- **Studio de contrôle** : connexion TikTok, aperçu du logo en cours **avec la réponse** (visible par toi seul), boutons Nouveau logo / Révéler / Pause, réglages, sons, classements, **simulateur** (faux cadeaux, faux messages, bouton « envoyer la bonne réponse ») pour tout tester sans être en live.
- **Page d'accueil** vitrine avec démo animée et guide de lancement.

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

Le jeu démarre automatiquement avec un premier logo. Les réglages, classements et logos personnalisés sont enregistrés dans `data/` (ignoré par git). Aucun compte ni service externe n'est nécessaire.

Pour le développement : `npm run dev` (redémarrage automatique avec `node --watch`).

---

## ☁️ Déployer sur Vercel

L'application est **prête à déployer telle quelle**, sans Upstash, sans Redis, sans daemon et sans variable d'environnement à ajouter.

### Étapes

1. Sur [vercel.com](https://vercel.com/) : **Add New… → Project** → importe le dépôt GitHub `perrierilan2011-collab/tiktokliveproject` (branche `main`, racine du dépôt).
2. Ne touche à rien dans les réglages (le fichier `vercel.json` force le preset **Express** et les redirections) et clique sur **Deploy**.
3. Ouvre `https://ton-projet.vercel.app/control` : le studio s'affiche avec le logo en cours et « TikTok déconnecté ».
4. Lance ton live TikTok, puis dans le studio : saisis ton **pseudo sans le @** et clique sur **Connecter**.
   - Si TikTok répond **401 « Anonymous access is not available »** (fréquent depuis Vercel), crée une **clé API Euler Stream gratuite** sur [eulerstream.com](https://www.eulerstream.com/), colle-la dans le champ **Clé API Euler Stream** de la carte *Connexion TikTok LIVE* puis reconnecte-toi. La clé est mémorisée par le serveur.
5. Dans TikTok LIVE Studio : *Ajouter une source* → **Lien** → colle `https://ton-projet.vercel.app/overlay` → résolution **1080 × 1920** → **son activé**. (OBS : source *Navigateur*, largeur 1080, hauteur 1920.)

> 💡 Le bouton **« Copier le lien overlay »** du studio copie l'URL de l'overlay correspondant à l'adresse utilisée pour ouvrir le studio. Ouvre donc le studio via l'URL de production Vercel.

### Comment ça marche (et ce qu'il faut savoir)

Tout tourne dans **une seule fonction Vercel** (`server.js`) : pages, API, WebSocket `/ws`, moteur du jeu et connexion TikTok réelle. L'état du jeu vit dans la mémoire de l'instance de fonction (les fichiers importés et les réglages dans `/tmp`, propre à l'instance). Aucun stockage externe n'est utilisé.

- **Redémarrages d'instance** : si Vercel recycle l'instance (après une longue période d'inactivité, un redéploiement, ou un changement d'instance), le jeu repart du logo #1 et la connexion TikTok est perdue : clique simplement à nouveau sur **Connecter**. Pendant un live, laisse l'overlay (et/ou le studio) ouvert pour garder l'instance active.
- **WebSockets** : une connexion Vercel Functions est coupée au bout de **300 s** maximum. L'overlay et le studio se reconnectent discrètement (badge affiché seulement après ~2,5 s hors ligne) et l'état est interpolé localement entre deux messages pour une barre de progression fluide.
- **Réglages et fichiers importés** : sur Vercel ils sont stockés dans `/tmp` (éphémère). Ils survivent tant que l'instance reste chaude, mais sont perdus si Vercel la redémarre. Limite d'upload : **4 Mo** par image/son (le corps des requêtes Vercel est limité à 4,5 Mo).
- **Une seule instance** : avec Fluid Compute, les requêtes de ton live (studio + overlay + API) sont servies par la même instance tant que le trafic reste faible. Évite d'ouvrir plusieurs studios ou de lancer plusieurs lives en parallèle sur le même déploiement.
- **Région** : tu peux choisir la région des fonctions dans les réglages du projet Vercel (par défaut Washington `iad1`). Pour être plus proche de toi, choisis par exemple Paris (`cdg1`).
- **Coûts** : les connexions WebSocket ouvertes comptent dans la mémoire provisionnée de Fluid Compute tant qu'elles restent actives ; ferme l'overlay/le studio quand tu ne fais pas de live.
- **Sécurité** : `/control` est public par défaut. Toute personne connaissant l'URL peut piloter le jeu et voir la réponse. Protège `/control` et `/api/*` (Basic Auth, Cloudflare Access, mot de passe côté proxy…) si nécessaire. Les identifiants TikTok (clé API Euler Stream, cookie `sessionid`) sont stockés dans `/tmp` : ne partage pas l'URL du studio.
- **Pages & 404 après redéploiement** : les pages HTML sont dans `views/` (incluses automatiquement dans la fonction par le preset Express de Vercel) et servies par des routes explicites `/`, `/control` et `/overlay`. `vercel.json` inclut aussi `public/**` (CSS/JS/favicon) et `views/**` dans `includeFiles`. Après un nouveau push, attends la fin du déploiement puis fais **Redeploy** si nécessaire (et vide le cache du navigateur si l'ancien 404 persiste).

### Variables d'environnement

| Variable | Défaut | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port d'écoute HTTP/WebSocket (local et Docker). |
| `NO_PREWARM` | — | `1` pour désactiver le préchauffage des logos au démarrage en local. |
| `DATA_DIR` | `data/` (local) / `$TMPDIR/dtl-data` (Vercel) | Dossier des réglages, classements, cache et fichiers importés. |
| `VERCEL`, `VERCEL_ENV`, `VERCEL_REGION` | fournies par Vercel | Détection automatique de l'environnement Vercel. |
| `SIGN_API_KEY` ou `EULER_API_KEY` | — | Clé API Euler Stream optionnelle côté serveur (utilisée si aucune clé n'est saisie dans le studio). |

Aucune variable n'est obligatoire sur Vercel : la clé API Euler Stream peut être saisie directement dans le studio.

---

## 🎬 Lancer ton live en 3 étapes

1. **Connecte ton pseudo TikTok** dans le studio (`/control`) pendant que ton live est lancé, puis clique sur **Connecter**. Le chat, les cadeaux et les likes arrivent automatiquement dans le jeu.
2. **Colle le lien de l'overlay dans TikTok LIVE Studio** : *Ajouter une source* → **Lien** → colle l'URL de l'overlay → résolution personnalisée **1080 × 1920** → **son activé**.
   - Alternative OBS : *Source* → *Navigateur*, URL de l'overlay, largeur `1080`, hauteur `1920`.
3. **C'est parti !** Les viewers écrivent leurs réponses dans le chat, les cadeaux accélèrent la révélation et déclenchent les alertes. Le premier à trouver marque des points (plus il trouve tôt, plus il gagne de points).

> 💡 **Ne pas ouvrir `views/index.html` directement** (double-clic, Live Server, aperçu statique) : ce n'est pas un site statique. Lance toujours `npm start` en local, ou passe par l'URL Vercel. Si la page est ouverte sans serveur, un bandeau d'aide s'affiche et les liens ne mènent plus à une page introuvable.

> ⚠️ **TikTok LIVE Studio exige un lien HTTPS public** : `http://localhost:3000/overlay` ne fonctionnera pas dans LIVE Studio sur une autre machine ni depuis leurs serveurs. Utilise l'URL Vercel (`https://…/overlay`), un hébergement HTTPS (Render, VPS…) ou un tunnel HTTPS (Cloudflare Tunnel, ngrok). Le studio et l'overlay doivent pointer vers **le même déploiement** pour partager l'état du jeu.

---

## ⚙️ Fonctionnement du jeu

| Réglage | Défaut | Description |
| --- | --- | --- |
| Durée de révélation | `75 s` | Temps pour passer du logo très pixelisé au logo net (15–600 s). |
| Délai avant le logo suivant | `6 s` | Durée d'affichage de la réponse / du gagnant avant le logo suivant. |
| Enchaînement automatique | activé | Passe seul au logo suivant après le délai. Désactivé : mode manuel (bouton « Nouveau logo »). |
| Bonus par diamant | `0,25 %` | Chaque diamant d'un cadeau ajoute ce pourcentage de révélation (ex. 100 💎 = +25 %). |
| Floutage / pixelisation de départ | `50 %` | Pourcentage de floutage initial (0–100 %). 0 % = logo net dès le départ ; 50 % ≈ grille 8×8 ; 100 % = grille 4×4 (très très pixelisé). Raccourcis 25 / 50 / 75 / 100 % dans le studio. |
| Fond de l'overlay | dégradé néon | Ou **transparent** pour incruster l'overlay sur ta caméra. |
| Afficher le chat / Top cadeaux / Top devineurs | activés | Masquent ou affichent les panneaux sur l'overlay (synchronisé avec la visibilité des blocs dans l'éditeur de mise en page). |
| Volume des alertes & sons | `85 %` | Volume maître des sons d'alerte (cadeaux / victoire) de l'overlay. |
| Musique de fond | désactivée | Lien de playlist YouTube / YouTube Music ou liens audio directs, volume dédié (défaut `40 %`) et activation. Voir [Musique de fond](#-musique-de-fond-playlist). |

**Score d'une bonne réponse :** `100 + (1 − progression) × 100` points, arrondi. Autrement dit, une réponse trouvée au tout début (progression ≈ 0) rapporte ~200 points, une réponse quand le logo est presque net rapporte ~100 points. Le premier à trouver déclenche la phase « révélé », affiche la bannière gagnant, joue le son de victoire et lance les confettis.

**Anti-spam :** un même message identique renvoyé par un joueur dans les 3 dernières secondes est ignoré. Les mots vides courants (« je pense que c'est… », « le logo », etc.) sont retirés avant comparaison, et les alias de chaque marque sont acceptés (ex. `mcdo` pour McDonald's, `yt` pour YouTube, `ps5` pour PlayStation).

Le jeu est **piloté par le serveur** : l'overlay ne reçoit jamais le nom de la marque tant que la phase n'est pas « révélé » (il reçoit seulement l'image, la catégorie comme indice et la progression). L'overlay et le studio se synchronisent par WebSocket (`/ws?role=overlay|control`) et HTTP.

### 🎨 Mise en page du live (éditeur visuel)

Dans le studio, la carte **« Mise en page du live »** affiche un aperçu live de l'overlay (iframe `/overlay?editor=1`). Tu peux :

- **glisser un bloc à la souris** directement dans l'aperçu (en-tête, titre, carte logo, bandeau gagnant, progression, top cadeaux, top devineurs, chat) ;
- **cliquer sur un bloc** (dans l'aperçu ou dans la liste) pour le sélectionner, puis régler sa **taille** (40 % à 200 %) ou le **recentrer** ;
- **masquer / afficher** chaque bloc avec l'œil 👁 dans la liste (les blocs masqués restent visibles en fantôme dans l'éditeur pour pouvoir les repositionner) ;
- **tout réinitialiser** ou **rafraîchir l'aperçu**.

Les positions sont stockées dans `settings.layout` (`x`, `y`, `scale`, `visible` par bloc) et enregistrées automatiquement à chaque déplacement ; l'overlay ouvert dans TikTok LIVE Studio les applique immédiatement.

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
- **Fichier** : importe ton propre son (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo sur Vercel). En local il est stocké dans `data/sounds/` ; sur Vercel dans `/tmp/dtl-data/sounds/` (éphémère).
- **↺** : revient au son synthétisé par défaut.
- **▶ Tester** : écoute le son résolu depuis le studio.
- **Volume général** : curseur maître (0–100 %).

Les sons distants sont relus via un proxy serveur (`/api/sound-proxy`) pour éviter les blocages CORS / mixed-content et sont mis en cache temporairement (30 min, 16 entrées max). En cas d'échec de lecture d'un fichier ou d'un lien, le son synthétisé correspondant est joué en secours.

> 💡 Dans TikTok LIVE Studio / OBS, pense à **activer le son de la source** (Lien / Navigateur). Les navigateurs bloquent parfois la lecture automatique avant la première interaction : le studio de contrôle débloque l'audio dès qu'on clique dedans ; pour l'overlay, LIVE Studio / OBS autorise généralement la lecture automatique.

---

## 🎵 Musique de fond (playlist)

Dans le studio, la carte **« Musique de fond (playlist) »** permet de diffuser une playlist en fond pendant le live :

- **Playlist YouTube / YouTube Music** : colle un lien du type `https://www.youtube.com/playlist?list=...` ou `https://music.youtube.com/playlist?list=...` (une vidéo YouTube simple ou un lien `watch?v=...&list=...` fonctionne aussi). La playlist est lue **en boucle** dans l'overlay via le lecteur officiel YouTube (son uniquement, lecteur caché). La vidéo doit autoriser la lecture intégrée.
- **Liens audio directs** : colle une ou plusieurs URL de fichiers audio ou de flux (`.mp3`, `.wav`, `.ogg`, `.m4a`, flux radio…) **une par ligne** ; elles sont lues dans l'ordre puis en boucle. Les liens `http://` sont relayés automatiquement par le serveur (`/api/sound-proxy`) pour éviter le blocage « contenu mixte » en HTTPS.
- **Volume de la musique** : curseur dédié de **0 à 100 %** (indépendant du volume des alertes). Le changement est appliqué **en direct** dans l'overlay ouvert dans TikTok LIVE Studio.
- **Activer la musique dans l'overlay** : case à cocher pour couper / réactiver la musique sans effacer le lien.
- **▶ Écouter un aperçu** : lit la playlist directement dans le studio (avec le volume courant) pour vérifier le son avant le live. Le bouton devient **⏹ Arrêter l'aperçu**.
- **Enregistrer le lien** : le lien est aussi enregistré automatiquement quand tu quittes le champ. Les réglages sont stockés dans `settings.music` (`url`, `volume`, `enabled`).

> ⚠️ Les liens **Spotify**, **Deezer**, **Apple Music**, **SoundCloud** ou **Tidal** ne sont **pas** lisibles directement (pas de flux audio public avec contrôle du volume) : utilise une playlist YouTube / YouTube Music ou des liens audio directs. Le studio te le signale dès que tu colles un lien non reconnu.

> 💡 Dans TikTok LIVE Studio / OBS, active le **son de la source Lien / Navigateur**. Si l'overlay est ouvert dans un navigateur classique, la lecture automatique peut être bloquée avant le premier clic : clique une fois dans la page pour lancer la musique. La musique est coupée dans l'aperçu d'édition de mise en page (iframe `?editor=1`) pour éviter un double son.

---

## 🖼️ Logos

- **322 marques incluses** dans `lib/brands.js` (streaming, TV, cinéma, réseaux sociaux, tech, gaming, mode, sport, auto, food, banques, énergie, espace, etc.), avec pour chacune un domaine, une catégorie et des alias de réponses.
- **Résolution des images** (dans l'ordre) :
  1. logo vectoriel **Simple Icons** coloré (170 marques couvertes) ;
  2. **favicon Google** (`s2/favicons?domain=…&sz=256`) sinon **icône du site** (`apple-touch-icon` / icône déclarée) ;
  3. **placeholder SVG** coloré avec l'initiale (jamais de logo manquant).
- **Cache** : en local, cache disque dans `data/cache/logos/` (14 jours pour les favicons, 7 jours pour les logos perso par URL). Sur Vercel, le cache est écrit dans `/tmp` (éphémère, propre à chaque instance de fonction) ; le navigateur met aussi les images en cache 24 h. Un **préchauffage en arrière-plan** récupère progressivement les images des marques sans logo Simple Icons au démarrage en local (désactivable avec `NO_PREWARM=1`) ; il n'est pas lancé sur Vercel.
- **Tirage sans répétition** : les logos sont piochés dans un « sac » mélangé ; on ne retombe pas sur le même logo avant d'avoir tout parcouru (et jamais deux fois de suite le même).
- **Logos personnalisés** : dans le studio, ajoute un **nom**, des **réponses alternatives** (séparées par des virgules) et une **image** (fichier png/jpg/webp/gif/svg ou URL `https://…`). Ils rejoignent immédiatement le tirage. En local : `data/custom-logos.json` + `data/uploads/` ; sur Vercel : `/tmp/dtl-data/` (éphémère). Suppression en un clic dans la liste.

> Les marques et logos affichés appartiennent à leurs propriétaires respectifs ; ce projet est un outil de divertissement non officiel.

---

## 🧪 Tester sans être en live

Le studio contient une section **« Tester sans être en live »** :

- **Cadeau de test** : presets prêts à l'emploi (Petit 5 💎, Moyen 25 💎, Gros 150 💎, Légendaire 500 💎) ou champs personnalisés (pseudo, cadeau, diamants, quantité). Tu vois l'alerte, le son, les confettis, la mise à jour du Top cadeaux et la progression qui saute.
- **Message de test** : envoie un message dans le chat (il apparaît dans le fil et peut être une bonne réponse) ou clique sur **« Envoyer la bonne réponse »** (utilise la réponse en cours, visible uniquement dans le studio).
- Les boutons du studio (**Nouveau logo**, **Révéler**, **Pause / Reprendre**) pilotent le jeu en direct.

Sur Vercel, ces tests fonctionnent exactement comme en live : ils permettent de vérifier que le studio, l'overlay et le moteur sont bien synchronisés avant de lancer le vrai live.

---

## 🔌 API HTTP (résumé)

Toutes les réponses sont en JSON. Les erreurs renvoient `{ "error": "message en français" }` avec un code 4xx/5xx.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, mode: 'local', host: 'node' \| 'vercel' }` |
| `GET` | `/api/state?role=control\|overlay` | État complet du jeu (réponse masquée pour `overlay` avant révélation ; champs supplémentaires pour `control`). Inclut `clock`, `events[]` et `serverNow`. |
| `POST` | `/api/connect` | `{ username, apiKey?, sessionId?, ttTargetIdc?, autoReconnect? }` — connexion au live TikTok |
| `POST` | `/api/disconnect` | Déconnexion TikTok |
| `POST` | `/api/game/next` | Lance un nouveau logo |
| `POST` | `/api/game/reveal` | Révèle la réponse manuellement |
| `POST` | `/api/game/pause` | `{ paused?: boolean }` — met en pause / reprend (sans argument : bascule) |
| `POST` | `/api/settings` | Met à jour un ou plusieurs réglages (`roundDuration`, `nextDelay`, `autoNext`, `boostPerDiamond`, `startBlur`, `layout`, `username`, `music.*`, `showChat`, `showGiftBoard`, `showGuessBoard`, `background`, `masterVolume`, `tiktok.*`) |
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
| `WS` | `/ws?role=overlay\|control` | État initial à la connexion, puis `{ type: 'state', … }` à chaque publication et `{ type: 'event', event }`. Les événements sont aussi inclus dans `state.events[]` avec un identifiant unique pour la déduplication. |

---

## 💾 Données & persistance

### En local (mode `npm start`, Docker, Render)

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

Aucun stockage externe : l'état du jeu est en mémoire dans l'instance de fonction, et les fichiers (réglages, classements, uploads, cache logos) sont écrits dans `/tmp/dtl-data/` — propre à l'instance et **éphémère**. Si Vercel redémarre ou remplace l'instance (inactivité prolongée, redéploiement), le jeu repart à zéro : reconnecte simplement ton pseudo TikTok dans le studio.

> Les identifiants TikTok sensibles (clé API Euler Stream, cookie `sessionid`) sont enregistrés en clair dans `settings.json` (local) ou `/tmp/dtl-data/settings.json` (Vercel) : ne partage pas ces données et ne les commit pas.

---

## ☁️ Autres déploiements

### Render (serveur unique, sans configuration)

Un blueprint [`render.yaml`](render.yaml) est fourni pour le serveur Node classique :

1. Sur [Render](https://render.com/) : **New** → **Blueprint** → sélectionne le dépôt GitHub. Render lit `render.yaml` et déploie le service Node.
2. Ouvre l'URL HTTPS fournie par Render (`https://ton-service.onrender.com/control`), connecte ton pseudo TikTok et colle `https://ton-service.onrender.com/overlay` dans TikTok LIVE Studio.

> Le plan gratuit de Render met le service en veille après inactivité (le premier chargement peut prendre ~50 s) et le disque est éphémère : réglages, classements et fichiers importés sont perdus à chaque redéploiement/redémarrage. Pour conserver `data/`, ajoute un **disque persistant** (plan payant) monté sur `/opt/render/project/src/data` (ou adapte `DATA_DIR`), ou déploie sur un VPS avec Docker.

### Docker / VPS

```bash
docker build -t devine-le-logo .
docker run -d --name devine-le-logo -p 3000:3000 -v devine-le-logo-data:/app/data --restart unless-stopped devine-le-logo
```

Le `Dockerfile` fourni utilise Node 20 Alpine, installe les dépendances de production et déclare `/app/data` comme volume. Place ensuite un reverse proxy HTTPS devant (Caddy, Nginx + Let's Encrypt, Traefik…) pour obtenir une URL `https://…/overlay` acceptée par TikTok LIVE Studio. Les WebSockets doivent être autorisés par le proxy (`Upgrade` / `Connection`).

---

## 🛠️ Dépannage

| Problème | Solution |
| --- | --- |
| Sur Vercel, le jeu est revenu au logo #1 et TikTok est déconnecté | L'instance de fonction a été redémarrée par Vercel (inactivité, redéploiement…). Reconnecte ton pseudo TikTok dans le studio ; garde l'overlay ou le studio ouvert pendant le live pour maintenir l'instance active. |
| Le build Vercel échoue avec `unused_function` | Vérifie que `vercel.json` contient bien `"framework": "express"`, que `functions` cible `server.js` et que `includeFiles` est bien un tableau (`["public/**", "views/**"]`, déjà configuré dans le dépôt). |
| 404 « La page n'existe pas » sur Vercel après un redéploiement | Vérifie que le dernier commit est bien déployé (Vercel → Deployments → **Redeploy** si besoin), puis ouvre l'URL de **production** (`/`, `/control` ou `/overlay`). Les pages sont désormais dans `views/` et servies par des routes explicites ; vide aussi le cache du navigateur. |
| « La page n'existe pas » quand je clique sur les boutons en local | La page a été ouverte sans serveur (fichier `views/index.html` en double-clic, Live Server, aperçu statique). Lance `npm start` puis ouvre **`http://localhost:3000`**, ou utilise l'URL Vercel de production. |
| Erreur 401 « Anonymous access is not available » / « x-api-key » | TikTok exige une **clé API Euler Stream gratuite** depuis ce réseau (surtout sur Vercel). Crée-la sur [eulerstream.com](https://www.eulerstream.com/), colle-la dans le champ **Clé API Euler Stream** de la carte *Connexion TikTok LIVE* puis reconnecte-toi. Si tu avais déjà tenté une connexion sans clé, le serveur réinitialise automatiquement le client pour prendre la nouvelle clé en compte. |
| « Ce compte n'est pas en live actuellement » | Lance ton live TikTok **avant** de te connecter, vérifie le pseudo (sans `@`), puis reconnecte-toi. |
| « Limite de signatures TikTok atteinte » | Ajoute une **clé API Euler Stream** gratuite (compte sur [eulerstream.com](https://www.eulerstream.com/)) dans le champ **Clé API Euler Stream** de la carte *Connexion TikTok LIVE*. |
| La connexion TikTok échoue ou se coupe | Vérifie ta connexion internet, laisse « Reconnexion automatique » cochée. En cas de blocage réseau, renseigne aussi les cookies `sessionid` / `tt-target-idc` (optionnels) dans les options avancées. Le pseudo saisi est mémorisé dans les réglages. |
| Le lien ne s'affiche pas dans TikTok LIVE Studio | L'URL doit être **HTTPS**, publique et accessible depuis la machine du live. `localhost` ne fonctionne pas dans le lecteur de LIVE Studio (utilise Vercel, un tunnel ou un hébergement). Vérifie aussi la résolution personnalisée **1080 × 1920**. |
| Pas de son dans l'overlay | Active le son de la source *Lien* / *Navigateur* dans LIVE Studio / OBS, monte le **Volume des alertes & sons** dans le studio, clique sur **Tester** pour vérifier le palier. Sur un navigateur, clique une fois dans la page pour autoriser l'audio. |
| La musique de fond ne se lance pas | Vérifie que **Activer la musique dans l'overlay** est coché, que le volume de la musique n'est pas à 0 % et clique sur **▶ Écouter un aperçu** dans la carte *Musique de fond* pour tester le lien. Pour YouTube : la vidéo doit exister et autoriser la lecture intégrée ; les liens Spotify / Deezer ne sont pas lisibles directement (utilise une playlist YouTube ou un lien `.mp3`). Dans LIVE Studio / OBS, active le son de la source *Lien* / *Navigateur*. |
| Upload refusé sur Vercel (« Fichier trop volumineux ») | La limite est de **4 Mo** sur Vercel (4,5 Mo de corps HTTP max). Compresse l'image ou le son, ou héberge-le derrière une URL (`imageUrl` / lien audio). |
| Un logo est un simple carré coloré avec une lettre | La marque n'a pas de logo Simple Icons et la récupération favicon/icône du site a échoué (site injoignable ou sans icône). Réessaie plus tard (cache 14 jours) ou ajoute l'image en logo personnalisé. |
| Le logo reste flou / pixelisé trop longtemps | Ajuste **Durée de révélation**, **Floutage / pixelisation de départ** (essaie 100 % pour un rendu extrême) et **Bonus par diamant** dans les réglages. |
| Le logo est flou dans TikTok LIVE Studio | Vérifie que la source *Lien* est bien en **1080 × 1920** (qualité maximale), que la connexion est suffisante et recharge l'overlay après un redéploiement. L'overlay rend désormais le logo en 1440 × 1440 et force des icônes vectorielles / haute résolution. |
| Les blocs de l'overlay ne sont pas là où je veux | Ouvre la carte **Mise en page du live** du studio : glisse les blocs à la souris, règle leur taille ou utilise **Tout réinitialiser**. |
| Le port 3000 est déjà utilisé | Lance avec `PORT=4000 npm start` (PowerShell : `$env:PORT=4000; npm start`). |
| L'overlay affiche « Reconnexion à l'overlay… » | La connexion WebSocket a atteint 300 s (normal sur Vercel) ou l'instance redémarre. La reconnexion est automatique et silencieuse ; le badge n'apparaît que si l'état tarde plus de ~2,5 s. |

---

## 🗂️ Structure du projet

```
├── server.js              # Express + WebSocket + API + moteur du jeu + TikTok (local, Vercel, Docker)
├── vercel.json            # preset Express, redirections, configuration de la fonction
├── lib/
│   ├── brands.js          # 322 marques (nom, domaine, catégorie, alias)
│   ├── logos.js           # registre, tirage sans répétition, images + cache, logos perso
│   ├── game.js            # moteur du jeu (phases, progression, réponses, classements, events)
│   ├── pixel.js           # échelle de floutage 0–100 % → taille de bloc (jusqu'à 4×4)
│   ├── tiktok.js          # connexion TikTok LIVE (chat, cadeaux, likes, reconnexion, clé Euler)
│   ├── sounds.js          # paliers, résolution MyInstant, proxy audio
│   ├── store.js           # réglages + persistance disque
│   ├── state.js           # construction de l'état client + interpolation (clock)
│   ├── event-log.js       # événements récents avec identifiants uniques
│   ├── blobstore.js       # stockage des fichiers importés (disque + cache mémoire)
│   ├── redis-keys.js      # constantes historiques (non utilisées sans stockage externe)
│   ├── usernames.js       # nettoyage du pseudo TikTok
│   └── util.js            # utilitaires (normalisation, slug, fetch sécurisé anti-SSRF…)
├── views/
│   ├── index.html         # page d'accueil (démo animée, guide, FAQ)
│   ├── control.html       # studio de contrôle + éditeur visuel de mise en page
│   └── overlay.html       # overlay live 1080 × 1920 (canvas logo 1440 × 1440)
├── public/
│   ├── css/               # landing.css, control.css, overlay.css
│   ├── js/                # pixel.js, audio.js, music.js, server-check.js, overlay.js, control.js, landing.js
│   └── favicon.svg
├── data/                  # généré à l'exécution en local (ignoré par git)
├── render.yaml            # blueprint Render (serveur unique)
├── Dockerfile             # image Docker du serveur (Node 20 Alpine)
└── package.json
```

---

## ⚠️ Avertissements

- Projet **non officiel**, sans lien avec TikTok. Il s'appuie sur la bibliothèque open source `tiktok-live-connector` ; TikTok peut modifier son API à tout moment et limiter/restreindre les connexions. Utilise-le dans le respect des conditions d'utilisation de TikTok et des droits des marques.
- Les logos et marques affichés appartiennent à leurs propriétaires respectifs ; ils sont utilisés ici à des fins de jeu/divertissement.
- N'expose pas ton studio de contrôle publiquement sans protection : toute personne connaissant l'URL `/control` peut piloter le jeu et voir la réponse en cours. Si besoin, place une authentification (Basic Auth, Cloudflare Access, VPN…) devant `/control` et `/api/*` côté proxy.
- Sur Vercel, l'état du jeu et les fichiers importés ne sont pas persistants : un redémarrage d'instance remet le jeu à zéro (voir [Déployer sur Vercel](#-déployer-sur-vercel)).

## 📄 Licence

MIT
