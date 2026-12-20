# 🎯 Devine le Logo LIVE

Le jeu de devinettes de logos pour tes **lives TikTok** : les spectateurs devinent des logos qui se **dé-pixelisent progressivement** dans le chat, les **cadeaux déclenchent des alertes animées avec sons**, le premier à trouver est annoncé à la révélation avec la réponse **lue à voix haute**, et tout s'affiche dans un **overlay vertical 1080 × 1920** prêt à coller dans **TikTok LIVE Studio** (ou OBS).

Interface, messages et documentation en français. Les sons par défaut sont synthétisés : aucun fichier externe n'est nécessaire pour démarrer.

> ☁️ **Déployable sur Vercel sans aucun stockage externe** : pas de Redis, pas d'Upstash, pas de daemon ni de variable à créer. Le jeu, le studio, l'overlay et la connexion TikTok tournent dans une seule fonction Vercel (`server.js`), avec un **polling HTTP automatique** côté studio et overlay (pas besoin de WebSocket sur Vercel). La **composition (mise en page)** est enregistrée côté serveur **et** dans le navigateur : elle est restaurée automatiquement même après un redémarrage d'instance Vercel. Voir [Déployer sur Vercel](#-déployer-sur-vercel).

---

## ✨ Fonctionnalités

- **TikTok Live Cloud (VPS Oracle 24/7)** : page `/cloud` pour diffuser en boucle tes vidéos vers TikTok LIVE via **FFmpeg** côté serveur (sans PC allumé), avec bibliothèque vidéo (normalisation H.264/AAC 1080×1920), playlist avec coupes et fondus, soundboard mixé dans le flux, identifiants TikTok chiffrés (AES-256-GCM, jamais renvoyés au navigateur), sessions SQLite, redémarrage automatique de FFmpeg et authentification admin par jeton. Installation clé en main sur **Oracle Cloud ARM64** : `deploy/install-oracle.sh`, service **systemd**, Caddy HTTPS optionnel et assistant `npm run vps:deploy`. Voir [TikTok Live Cloud sur VPS Oracle](#-tiktok-live-cloud-sur-vps-oracle-arm64).
- **Chat TikTok LIVE connecté** : le serveur se connecte au live de ton pseudo (`tiktok-live-connector`) et lit les messages en temps réel. Les bonnes réponses sont détectées automatiquement (majuscules, accents, ponctuation, alias, réponses alternatives et **petites fautes de frappe** acceptés : une lettre oubliée/en trop, inversion ou erreur de lettre ne bloque plus la réponse).
- **Dé-pixelisation progressive** : le logo démarre plus ou moins pixelisé selon un **pourcentage de floutage initial (0–100 %)** puis devient net petit à petit. La dé-pixelisation est **rapide au début** (le logo devient identifiable vite) puis **ralentit sur la fin** pour laisser aux spectateurs le temps d'écrire leur réponse dans le chat et qu'elle soit bien détectée. À 50 % le logo démarre en grille ~8×8 ; à 100 % en grille **4×4** (très très pixelisé, quasi impossible à deviner). Durée, floutage de départ, délai entre les logos et enchaînement automatique sont réglages dans le studio (avec raccourcis 25 / 50 / 75 / 100 %).
- **Recherche jusqu'au bout, premier trouveur à la révélation** : quand un viewer trouve le logo, **le logo n'est pas révélé** et les autres viewers continuent de chercher jusqu'à la fin du chrono. Le premier à avoir trouvé est mémorisé et affiché à la révélation (avec la réponse) ; le moteur annonce aussi la réponse **à voix haute en français** sur l'overlay (`speechSynthesis`). Chaque joueur marque ses points une seule fois par manche (plus la réponse est rapide, plus elle rapporte).
- **Cadeaux & alertes sons** : chaque cadeau déclenche une alerte animée (couleur, halo, confettis selon le palier) et un son. 4 paliers : petit (1–9 💎), moyen (10–49 💎), gros (50–199 💎), légendaire (200 💎 et +). Aucun bonus de révélation par diamant : la progression dépend uniquement du temps.
- **Classements en direct & show tous les 5 logos** : Top cadeaux (diamants) et Top devineurs (points) affichés sur l'overlay et dans le studio, avec **taille du classement des devineurs réglable de 1 à 10** (10 par défaut, mise en page compacte adaptée à l'overlay). **Tous les 5 logos** (manches 5, 10, 15…), une **animation plein écran** affiche le **grand classement des devineurs** (podium, avatars, points, lignes qui défilent) pendant quelques secondes avant de laisser place au logo.
- **Moteur audio unifié & fiable** : un seul moteur Web Audio (`public/js/audio.js`) pour les alertes, la voix et la musique intégrée, avec **volumes séparés** (général, alertes/cadeaux, voix, musique), bouton **Activer le son** dans le studio et pilule **Activer le son** sur l'overlay (masquée automatiquement dès que l'hôte autorise l'autoplay, affichée seulement si le navigateur bloque le son), et tests intégrés (alerte, voix, mélodie). La **musique intégrée** (`builtin`) est synthétisée en Web Audio : elle fonctionne sans lien ni connexion et prend automatiquement le relais si un lien YouTube / Deezer / audio échoue.
- **Sons personnalisables** : sons synthétisés inclus (Web Audio), ou **lien MyInstant** (page ou `.mp3` direct, résolu automatiquement), ou **upload de fichier audio** (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo max sur Vercel) par palier et pour la révélation du logo. Coller `builtin` dans le champ musique sélectionne la musique intégrée.
- **Musique de fond (playlist) & titre en cours** : colle un lien de **playlist YouTube / YouTube Music** (ou une vidéo YouTube), une **playlist Deezer** (ou un titre / album Deezer, lu **en entier** via YouTube, extrait 30 s seulement en secours), plusieurs **liens audio directs** (.mp3, flux radio…) ou `builtin` (musique intégrée hors ligne). La musique est lue en boucle dans l'overlay, avec **volume réglable en direct** (0–100 %), activation on/off, secours automatique, bouton **⏭ Musique suivante** et bouton **Écouter un aperçu** dans le studio. Le **nom de la musique en cours** (titre, artiste, **pochette Deezer / miniature YouTube**, et pseudo du viewer s'il s'agit d'un choix par cadeau) s'affiche en permanence sur l'overlay dans le bloc **« Musique en cours »**.
- **Son direct dans LIVE Studio, sans Chrome ni son sur le PC** : la source **« Lien »** de TikTok LIVE Studio avec **Turn on sound** envoie directement le son de l'overlay (alertes, voix, musique) dans le live. L'overlay tente de démarrer l'audio automatiquement au chargement (autoplay autorisé par LIVE Studio / OBS) : aucun clic ni ouverture de Chrome n'est nécessaire, et la pilule **Activer le son** ne s'affiche que si le navigateur hôte bloque l'autoplay. Pour ne pas entendre la musique sur ton PC, désactive le **monitoring audio** de la source dans le mixeur de LIVE Studio (OBS : « Contrôler l'audio via OBS » sans monitoring). La page ne peut pas couper elle-même un retour audio activé par l'application hôte. La page dédiée **`/audio`** reste disponible comme source séparée, et `?mute=1` coupe le son de l'overlay quand on l'utilise.
- **Choisir la musique avec un cadeau** : si un viewer offre un cadeau d'au moins le nombre de pièces configuré (50 💎 par défaut, réglable, 0 = désactivé), **son prochain message dans le chat choisit la musique** (nom du titre, lien YouTube ou Deezer). Le titre choisi est résolu et joué **en entier** dans l'overlay, puis la playlist reprend. L'offre est **écrite en permanence sur l'overlay**, avec l'annonce du viewer éligible, l'alerte cadeau et le titre choisi.
- **Logos à l'infini** : **272 marques** incluses, choisies parmi les marques **françaises ou très connues en France** (115 avec logo vectoriel Simple Icons, les autres via icône haute résolution du site / manifeste web / favicon Google, avec placeholder de secours), tirage aléatoire **sans répétition**, et **logos personnalisés illimités** (image fichier ou URL + réponses acceptées).
- **Overlay 1080 × 1920 très net** : header LIVE, carte logo, barre de révélation, bannière premier trouveur / réponse, top cadeaux, top devineurs, chat, alertes cadeaux, confettis. Le canvas du logo est rendu en **2048 × 2048** (logos vectoriels Simple Icons en grand format, icônes de site / manifeste web haute résolution privilégiées). L'interface évite les filtres `backdrop-filter`, les scanlines sur le logo et le `transform: scale()` : la mise à l'échelle de l'overlay se fait en **CSS `zoom`** (texte re-rastérisé à la taille réelle, aucun rééchantillonnage flou) et reste 1:1 sans transform en 1080 × 1920. Si la source est plus petite que 1080 × 1920 (ex. le 800 × 600 par défaut de LIVE Studio), un bandeau discret le signale à l'écran pour corriger la résolution. Fond dégradé néon ou **transparent** (pour se superposer à ta caméra dans OBS / LIVE Studio).
- **Éditeur visuel de mise en page** : dans le studio, un aperçu live de l'overlay permet de **déplacer les blocs à la souris** (en-tête, titre, carte logo, bandeau premier trouveur, progression, musique en cours, classements, chat), de les **masquer/afficher**, de changer leur **taille** et de tout réinitialiser. La **composition est enregistrée automatiquement** (serveur + navigateur) et appliquée en direct, même après un redémarrage de l'instance Vercel.
- **Studio de contrôle simplifié en onglets** : barre latérale **Direct / Réglages / Audio / Habillage / Outils**, avec centre audio (volumes, tests, notice PC muet), réglages, éditeur visuel de mise en page, logos personnalisés, classements et **simulateur** (faux cadeaux, faux messages, bouton « envoyer la bonne réponse ») pour tout tester sans être en live.
- **Page d'accueil** vitrine repensée avec démo animée et guide de lancement.

---

## 🚀 Démarrage rapide en local

**Prérequis :** [Node.js](https://nodejs.org/) **22.13 ou plus** (**24 LTS recommandé** ; `node:sqlite` est utilisé par TikTok Live Cloud) et npm.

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
| Audio du live | `http://localhost:3000/audio` | Page audio seule (source séparée OBS / LIVE Studio) |
| TikTok Live Cloud | `http://localhost:3000/cloud` | Tableau de bord du serveur de diffusion (nécessite Node 22.13+ et FFmpeg) |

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
5. Dans TikTok LIVE Studio : *Ajouter une source* → **Lien** → colle `https://ton-projet.vercel.app/overlay` → active **Turn on sound** (le son part directement dans le live) → *Résolution personnalisée* **1080 × 1920** → **Always keep active** → clic droit → *Plein écran* → *Ajuster à l'écran*. Pour ne pas l'entendre sur ton PC, coupe le **monitoring audio** de cette source dans le mixeur de LIVE Studio. (OBS : source *Navigateur*, largeur 1080, hauteur 1920, **Contrôler l'audio via OBS** sans monitoring.)

> 💡 Le bouton **« Copier le lien overlay »** du studio copie l'URL de l'overlay correspondant à l'adresse utilisée pour ouvrir le studio. Ouvre donc le studio via l'URL de production Vercel.

### Comment ça marche (et ce qu'il faut savoir)

Tout tourne dans **une seule fonction Vercel** (`server.js`) : pages, API, moteur du jeu et connexion TikTok réelle. Sur Vercel, `server.js` exporte directement l'application Express (handler officiel du preset Express) et le studio / l'overlay se synchronisent par **polling HTTP de `/api/state`** toutes les ~0,7 s (avec alertes cadeaux et enchaînement automatique). En local, sur Render et Docker, le WebSocket `/ws` reste utilisé en temps réel (les clients basculent automatiquement du WebSocket au polling si besoin). L'état du jeu vit dans la mémoire de l'instance de fonction (les fichiers importés et les réglages dans `/tmp`, propre à l'instance). Aucun stockage externe n'est utilisé.

- **Plusieurs instances Vercel sans stockage partagé** : Vercel peut répartir les requêtes entre plusieurs instances isolées. Le studio et l'overlay transportent donc leur dernier snapshot connu dans chaque requête (`sync` dans le corps du POST `/api/state`, `_sync` dans les mutations) : l'instance qui répond s'aligne d'abord sur la révision logique `rev` la plus récente avant de traiter la requête, puis renvoie le snapshot à jour. Le logo de chaque manche est tiré de façon **déterministe** (graine de session + numéro de manche) et les transitions automatiques sont ancrées sur des instants communs, donc toutes les instances affichent le même logo, la même manche et la même progression. Une instance froide s'amorce avec une révision `0` sans jamais écraser une session établie, et les clients ignorent tout état plus ancien que celui déjà affiché (pas d'alternance ni de logos superposés).

- **Composition (mise en page) persistante** : la composition est enregistrée côté serveur (`settings.layout` + horodatage `layoutUpdatedAt`) et **sauvegardée dans le `localStorage` du navigateur** (clé `dtl-layout-v1`) par le studio et l'overlay. Si Vercel recycle l'instance et repart avec les positions par défaut, le studio (ou l'overlay, s'il est seul ouvert) réapplique automatiquement sa composition mémorisée et la renvoie au serveur. Les autres réglages (durée, musique, sons…) et les fichiers importés restent dans `/tmp` et ne survivent pas à un redémarrage d'instance.
- **Redémarrages d'instance** : si Vercel recycle l'instance (après une longue période d'inactivité, un redéploiement ou un changement d'instance), le studio et l'overlay encore ouverts réinjectent automatiquement leur snapshot : la manche en cours, les réglages, la composition et les classements sont restaurés. La **connexion TikTok** (WebSocket côté serveur) est en revanche perdue : clique simplement à nouveau sur **Connecter**. Si tous les clients sont fermés et toutes les instances recyclées, le jeu repart sur une manche déterministe. Pendant un live, laisse l'overlay (et/ou le studio) ouvert pour garder la session active.
- **WebSocket / polling** : en local la synchronisation est instantanée par WebSocket (`/ws`) ; sur Vercel, le WebSocket n'est pas nécessaire : le polling `/api/state` prend le relais immédiatement et met à jour l'overlay et le studio ~1 fois par seconde (badge « Reconnexion » affiché uniquement si aucun état n'arrive pendant ~2,5 s). La progression est interpolée localement entre deux états pour une barre fluide.
- **Réglages et fichiers importés** : sur Vercel ils sont stockés dans `/tmp` (éphémère). Ils survivent tant que l'instance reste chaude, mais sont perdus si Vercel la redémarre (sauf la composition restaurée depuis le navigateur). Limite d'upload : **4 Mo** par image/son (le corps des requêtes Vercel est limité à 4,5 Mo).
- **Logos personnalisés sur Vercel** : la liste des logos personnalisés est synchronisée entre instances via le snapshot, mais un **fichier image importé** n'existe que dans `/tmp` de l'instance qui l'a reçu. Préfère une **URL d'image** (`https://…`) pour qu'elle soit disponible partout ; même limite pour les fichiers audio importés (les liens audio et les réglages sont synchronisés).
- **Région** : tu peux choisir la région des fonctions dans les réglages du projet Vercel (par défaut Washington `iad1`). Pour être plus proche de toi, choisis par exemple Paris (`cdg1`).
- **Coûts** : sur Vercel, garder l'overlay et le studio ouverts entretient l'instance et génère des requêtes de polling (~1 à 2 par seconde) ; ferme-les quand tu ne fais pas de live. En local, les WebSockets ouverts comptent dans la mémoire du processus.
- **Sécurité** : `/control` est public par défaut. Toute personne connaissant l'URL peut piloter le jeu et voir la réponse. Protège `/control` et `/api/*` (Basic Auth, Cloudflare Access, mot de passe côté proxy…) si nécessaire. Les identifiants TikTok (clé API Euler Stream, cookie `sessionid`) sont stockés dans `/tmp` : ne partage pas l'URL du studio.
- **Pages & 404 après redéploiement** : les pages HTML sont dans `views/` (incluses automatiquement dans la fonction par le preset Express de Vercel) et servies par des routes explicites `/`, `/control` et `/overlay`. `vercel.json` inclut aussi `public/**` (CSS/JS/favicon) via `"includeFiles": "public/**"` — **une chaîne**, pas un tableau (le schéma Vercel rejette les tableaux pour ce champ et le build échoue). Après un nouveau push, attends la fin du déploiement puis fais **Redeploy** si nécessaire (et vide le cache du navigateur si l'ancien 404 persiste).
- **Vérifier que la fonction Vercel répond** : ouvre `https://ton-projet.vercel.app/api/health` → tu dois voir `{"ok":true,"mode":"local","host":"vercel","ws":false,...}`. Les pages `/control` et `/overlay` doivent répondre 200. En cas de `FUNCTION_INVOCATION_FAILED`, ouvre Vercel → Deployments → dernier déploiement → **Runtime Logs** pour voir l'erreur exacte, puis **Redeploy**.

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
2. **Colle le lien de l'overlay dans TikTok LIVE Studio** : *Ajouter une source* → **Lien** → colle l'URL de l'overlay → active **Turn on sound** → résolution personnalisée **1080 × 1920** → **Always keep active** → *Plein écran* → *Ajuster à l'écran*. Le son (alertes, voix, musique) est alors envoyé directement au live, sans ouvrir Chrome ; l'overlay démarre l'audio automatiquement. Pour ne pas l'entendre sur ton PC, désactive le **monitoring audio** de la source dans le mixeur de LIVE Studio.
   - Alternative OBS : *Source* → *Navigateur*, URL de l'overlay, largeur `1080`, hauteur `1920`, puis **Contrôler l'audio via OBS** sans monitoring (ou clic droit → *Interact* pour cliquer sur la pilule « Activer le son » si elle apparaît).
   - Si la pilule **Activer le son** apparaît sur l'overlay, c'est que le navigateur hôte a bloqué l'autoplay : un clic dessus débloque tout le son pour la session.
3. **C'est parti !** Les viewers écrivent leurs réponses dans le chat, les cadeaux déclenchent les alertes sons. Quand quelqu'un trouve, le logo reste caché et les autres continuent de chercher ; à la révélation, le premier trouveur et la réponse s'affichent et la réponse est annoncée à voix haute. Chaque joueur marque ses points une fois par manche (plus il trouve tôt, plus il gagne de points).

> 💡 **Ne pas ouvrir `views/index.html` directement** (double-clic, Live Server, aperçu statique) : ce n'est pas un site statique. Lance toujours `npm start` en local, ou passe par l'URL Vercel. Si la page est ouverte sans serveur, un bandeau d'aide s'affiche et les liens ne mènent plus à une page introuvable.

> ⚠️ **TikTok LIVE Studio exige un lien HTTPS public** : `http://localhost:3000/overlay` ne fonctionnera pas dans LIVE Studio sur une autre machine ni depuis leurs serveurs. Utilise l'URL Vercel (`https://…/overlay`), un hébergement HTTPS (Render, VPS…) ou un tunnel HTTPS (Cloudflare Tunnel, ngrok). Le studio et l'overlay doivent pointer vers **le même déploiement** pour partager l'état du jeu.

---

## ⚙️ Fonctionnement du jeu

| Réglage | Défaut | Description |
| --- | --- | --- |
| Durée de révélation | `75 s` | Temps pour passer du logo très pixelisé au logo net (15–600 s). À la fin du chrono, le logo est révélé en clair. |
| Délai avant le logo suivant | `6 s` | Durée d'affichage de la réponse et du premier trouveur avant le logo suivant. |
| Enchaînement automatique | activé | Passe seul au logo suivant après le délai. Désactivé : mode manuel (bouton « Nouveau logo »). |
| Taille du classement des devineurs | `10` | Nombre de joueurs affichés dans le Top devineurs (1 à 10), sur l'overlay comme dans le studio. Au-delà de 3 joueurs, l'overlay passe automatiquement en lignes compactes puis denses. |
| Floutage / pixelisation de départ | `50 %` | Pourcentage de floutage initial (0–100 %). 0 % = logo net dès le départ ; 50 % ≈ grille 8×8 ; 100 % = grille 4×4 (très très pixelisé). Raccourcis 25 / 50 / 75 / 100 % dans le studio. |
| Fond de l'overlay | dégradé néon | Ou **transparent** pour incruster l'overlay sur ta caméra. |
| Afficher le chat / Top cadeaux / Top devineurs | activés | Masquent ou affichent les panneaux sur l'overlay (synchronisé avec la visibilité des blocs dans l'éditeur de mise en page). |
| Volume général | `85 %` | Volume maître de tout le son du live (alertes, voix, musique). À 0 %, tout est muet. |
| Volume des alertes & cadeaux | `100 %` | Volume des sons de cadeaux et de la fanfare de révélation (multiplié par le volume général). |
| Volume de la voix | `100 %` | Volume de l'annonce vocale de la révélation (multiplié par le volume général). |
| Musique de fond | désactivée | Lien de playlist YouTube / YouTube Music, de playlist Deezer (titres complets via YouTube), liens audio directs ou `builtin` (musique intégrée), volume dédié (défaut `40 %`), activation, secours automatique et cadeau pour choisir la musique (défaut `50` 💎). Voir [Musique de fond](#-musique-de-fond-playlist). |

**Score d'une bonne réponse :** `100 + (1 − progression) × 100` points, arrondi. Autrement dit, une réponse trouvée au tout début (progression ≈ 0) rapporte ~200 points, une réponse quand le logo est presque net rapporte ~100 points. Chaque joueur ne marque qu'une fois par manche (un second message correct du même joueur ne rapporte rien de plus).

**Recherche et révélation :** une bonne réponse **ne révèle pas le logo** et ne coupe pas le chrono : les autres viewers continuent de chercher. Le premier joueur à avoir trouvé est mémorisé (`winner`) et les messages système n'écrivent jamais le nom du logo avant la révélation. Quand le chrono arrive à 0 (ou quand tu cliques sur **Révéler**), le logo s'affiche en clair, la bannière indique **« Premier trouveur : @pseudo »** avec la réponse (ou « Personne n'a trouvé à temps »), le son de révélation et les confettis se déclenchent, et l'overlay prononce **« La réponse était : [logo] »** en français (voix française du navigateur via `speechSynthesis`, une seule fois par manche, volume maître respecté).

**Anti-spam :** un même message identique renvoyé par un joueur dans les 3 dernières secondes est ignoré. Les mots vides courants (« je pense que c'est… », « le logo », etc.) sont retirés avant comparaison, et les alias de chaque marque sont acceptés (ex. `mcdo` pour McDonald's, `yt` pour YouTube, `ps5` pour PlayStation). **Les petites fautes de frappe sont tolérées** : jusqu'à 1 lettre oubliée/en trop, inversée ou remplacée pour un nom de 4 à 6 lettres, jusqu'à 2 fautes au-delà (la première lettre doit rester la même pour éviter les confusions, et les noms de moins de 4 lettres restent stricts ; l'ordre des mots d'un nom composé est libre). Ex. : `Nkie`, `nikee` ou `air nike` sont acceptés pour Nike ; `Mike` est refusé.

Le jeu est **piloté par le serveur** : l'overlay ne reçoit jamais le nom de la marque tant que la phase n'est pas « révélé » (il reçoit seulement l'image, la catégorie comme indice et la progression). L'overlay et le studio se synchronisent par WebSocket (`/ws?role=overlay|control`) en local/Render/Docker et par polling HTTP (`/api/state?role=overlay|control`) sur Vercel ou en cas de coupure.

### 🎨 Mise en page du live (éditeur visuel)

Dans le studio, la carte **« Mise en page du live »** affiche un aperçu live de l'overlay (iframe `/overlay?editor=1`). Tu peux :

- **glisser un bloc à la souris** directement dans l'aperçu (en-tête, titre, carte logo, bandeau premier trouveur, progression, musique en cours, top cadeaux, top devineurs, chat) ;
- **cliquer sur un bloc** (dans l'aperçu ou dans la liste) pour le sélectionner, puis régler sa **taille** (40 % à 200 %) ou le **recentrer** ;
- **masquer / afficher** chaque bloc avec l'œil 👁 dans la liste (les blocs masqués restent visibles en fantôme dans l'éditeur pour pouvoir les repositionner) ;
- **tout réinitialiser** ou **rafraîchir l'aperçu**.

Les positions sont stockées dans `settings.layout` (`x`, `y`, `scale`, `visible` par bloc) avec un horodatage `settings.layoutUpdatedAt`, enregistrées automatiquement à chaque déplacement sur le serveur (`POST /api/settings`) **et** dans le `localStorage` du navigateur (clé `dtl-layout-v1`). L'overlay ouvert dans TikTok LIVE Studio les applique immédiatement.

- **Persistance après redémarrage** : si l'instance Vercel redémarre (réglages serveur revenus par défaut, `layoutUpdatedAt: 0`), le studio ou l'overlay compare la composition mémorisée dans le navigateur avec celle du serveur et **restaure automatiquement la plus récente** (puis la renvoie au serveur pour que l'autre page la retrouve). En cas d'erreur réseau, la composition reste sauvegardée localement et l'envoi est retenté automatiquement. Pour repartir d'une composition vierge sur un navigateur donné, utilise **Tout réinitialiser** puis enregistre (ou vide le stockage du site).

---

## 🔊 Sons & alertes cadeaux

Par défaut, chaque palier utilise un **son synthétisé** (Web Audio) — rien à installer :

| Palier | Diamants | Alerte | Son par défaut |
| --- | --- | --- | --- |
| Petit cadeau | 1 – 9 💎 | Bleu cyan | Petit « pop » cristallin |
| Cadeau moyen | 10 – 49 💎 | Violet | Arpège montant |
| Gros cadeau | 50 – 199 💎 | Rose / orange | Whoosh + accord + sub |
| Cadeau légendaire | 200 💎 et + | Or | Fanfare épique + confettis + flash |
| Révélation du logo | — | — | Fanfare de victoire + confettis + annonce vocale de la réponse |

Pour personnaliser un son dans le studio, section **Sons & alertes cadeaux** :

- **Lien MyInstant** : colle l'URL d'une page `myinstants.com/instant/...` ou d'un `.mp3` direct puis clique sur **OK**. Le serveur extrait automatiquement le fichier `.mp3` de la page et l'enregistre dans les réglages.
- **Fichier** : importe ton propre son (mp3, wav, ogg, m4a, aac, flac, webm — 8 Mo max en local, 4 Mo sur Vercel). En local il est stocké dans `data/sounds/` ; sur Vercel dans `/tmp/dtl-data/sounds/` (éphémère).
- **↺** : revient au son synthétisé par défaut.
- **▶ Tester** : écoute le son résolu depuis le studio.
- **Volume général** : curseur maître (0–100 %).

Les sons distants sont relus via un proxy serveur (`/api/sound-proxy`) pour éviter les blocages CORS / mixed-content et sont mis en cache temporairement (30 min, 16 entrées max). En cas d'échec de lecture d'un fichier ou d'un lien, le son synthétisé correspondant est joué en secours.

> 💡 Dans TikTok LIVE Studio, active **Turn on sound** sur la source **Lien** (OBS : **Contrôler l'audio via OBS** sur la source navigateur). L'overlay tente de démarrer l'audio dès son chargement : quand l'hôte autorise l'autoplay (cas de LIVE Studio / OBS), tout fonctionne sans clic et la pilule « Activer le son » reste masquée. Si elle apparaît, c'est que le navigateur a bloqué l'autoplay : un clic dessus (ou clic droit → Interact dans OBS) débloque l'AudioContext, la musique et les alertes.

---

## 🎵 Musique de fond (playlist)

Dans le studio, la carte **« Musique de fond (playlist) »** permet de diffuser une playlist en fond pendant le live :

- **Playlist YouTube / YouTube Music** : colle un lien du type `https://www.youtube.com/playlist?list=...` ou `https://music.youtube.com/playlist?list=...` (une vidéo YouTube simple ou un lien `watch?v=...&list=...` fonctionne aussi). La playlist est lue **en boucle** dans l'overlay via le lecteur officiel YouTube (son uniquement, lecteur caché). La vidéo doit autoriser la lecture intégrée.
- **Playlist Deezer** : colle un lien de playlist `https://www.deezer.com/fr/playlist/...` (ou un lien court `https://link.deezer.com/...`, un titre `/track/...` ou un album `/album/...`). Le serveur interroge l'API publique Deezer (`/api/deezer/resolve`) pour récupérer **toutes les pistes** (jusqu'à 100 titres par playlist). Chaque titre est ensuite recherché sur YouTube côté serveur (`/api/music/search`) et lu **en entier** dans un lecteur YouTube dédié, en séquence puis en boucle. Si un titre n'est pas lisible en intégré sur YouTube, le lecteur bascule automatiquement sur l'**extrait MP3 officiel de 30 s** fourni par Deezer (`/api/deezer/preview/:id`, URL fraîche car les liens Deezer expirent au bout de ~15 min) ; s'il n'y a pas d'extrait, il passe au titre suivant.
- **⏭ Musique suivante** : le bouton du studio incrémente `settings.music.skipSeq` et fait passer l'overlay (et l'aperçu du studio) à la piste suivante de la playlist — YouTube, Deezer ou audio direct — sans attendre la fin du titre.
- **Liens audio directs** : colle une ou plusieurs URL de fichiers audio ou de flux (`.mp3`, `.wav`, `.ogg`, `.m4a`, flux radio…) **une par ligne** ; elles sont lues dans l'ordre puis en boucle. Les liens `http://` sont relayés automatiquement par le serveur (`/api/sound-proxy`) pour éviter le blocage « contenu mixte » en HTTPS.
- **Volume de la musique** : curseur dédié de **0 à 100 %** (indépendant du volume des alertes). Le changement est appliqué **en direct** dans l'overlay ouvert dans TikTok LIVE Studio.
- **Activer la musique dans l'overlay** : case à cocher pour couper / réactiver la musique sans effacer le lien.
- **▶ Écouter un aperçu** : lit la playlist directement dans le studio (avec le volume courant) pour vérifier le son avant le live. Le bouton devient **⏹ Arrêter l'aperçu**.
- **Enregistrer le lien** : le lien est aussi enregistré automatiquement quand tu quittes le champ. Les réglages sont stockés dans `settings.music` (`url`, `volume`, `enabled`, `requestDiamonds`, `skipSeq`).

### 🎵 Affichage du nom de la musique en cours

Le bloc **« Musique en cours »** (`#musicNow`, bloc `nowPlaying` de la mise en page) affiche en bas de l'overlay une pastille **« 🎵 EN COURS · Titre — Artiste »**, avec la **pochette** de la musique quand elle est disponible :

- **Playlist YouTube** : titre, auteur et miniature de la vidéo en cours (lecture via l'API IFrame YouTube, avec repli oEmbed serveur `/api/youtube/oembed`), mis à jour à chaque changement de titre de la playlist.
- **Playlist / titre Deezer** : artiste, titre et **pochette de l'album fournie par Deezer** (y compris pendant le chargement et l'extrait 30 s).
- **Liens audio directs** : nom déduit du fichier de l'URL (ex. `Ma Chanson.mp3` → « Ma Chanson »).
- **Musique intégrée** : « Musique intégrée ».
- **Choix d'un viewer** : titre, artiste et miniature YouTube, avec la mention **« choix de @pseudo »**.

Si la pochette ne charge pas (image bloquée ou hors ligne), la pastille bascule automatiquement sur l'icône 🎵.

La pastille est **masquée** quand aucune musique n'est active (pas de lien, musique désactivée, en pause ou en erreur) et **réapparaît automatiquement** dès qu'une piste est lancée. Dans l'éditeur **Habillage**, le bloc est visible avec un texte d'exemple (« Titre de la musique — Artiste ») : tu peux le déplacer, changer sa taille ou le masquer comme les autres blocs (`settings.layout.nowPlaying`). Le bloc est aussi mis à jour sur la page `/audio`.

### 🎁 Choisir la musique avec un cadeau

- Dans la carte *Musique de fond*, le champ **« 🎁 Cadeau pour choisir la musique (pièces) »** définit le seuil de pièces (diamants) nécessaire : **50 💎 par défaut**, modifiable à tout moment (0 = fonction désactivée). Le seuil est appliqué immédiatement et écrit sur l'overlay : *« 🎁 50 pièces = choisis la musique dans ton prochain message 💬 »*.
- Dès qu'un viewer envoie un cadeau dont le total atteint au moins ce seuil (le total du cadeau = pièces unitaires × quantité, cumulé si le cadeau est envoyé en plusieurs fois), il gagne le droit de choisir la musique : son pseudo s'affiche sur l'overlay (*« 🎵 @viewer peut choisir la musique ! Écris le nom du titre dans le chat »*), l'alerte cadeau l'indique et un message système apparaît dans le chat. Les droits gagnés se cumulent (jusqu'à 5 en attente par viewer).
- Le **prochain message** de ce viewer dans le chat est interprété comme son choix de musique (il ne compte pas comme une réponse au logo) : il peut écrire le **nom du titre et de l'artiste** (ex. : `Daft Punk Get Lucky`), coller un **lien YouTube** ou un **lien Deezer**. Le serveur cherche la meilleure vidéo lisible en intégré (chaînes officielles « - Topic », VEVO, durée complète, karaoké/covers/remix évités), la joue **en entier** dans l'overlay en mettant la playlist en pause, puis reprend la playlist à la fin. Le titre choisi et le pseudo sont annoncés sur l'overlay et dans le chat. **Si le titre est introuvable**, la **musique en cours continue** sans interruption, un message clair s'affiche sur l'overlay (« La musique en cours continue ») et le **crédit de choix est rendu au viewer** pour qu'il réessaie avec un autre nom dans son prochain message (sans nouveau cadeau).
- Dans le studio, la ligne de statut sous la carte musique rappelle le seuil, les viewers en attente de choix et le dernier titre choisi. Le simulateur permet de tester : envoie un cadeau d'au moins le seuil au même pseudo, puis un message avec un titre.

> ⚠️ **Deezer** est utilisé pour la liste des titres et comme secours (extraits officiels de 30 s) ; la lecture complète des titres Deezer se fait via **YouTube** (recherche serveur sans clé API). Certaines vidéos interdisent la lecture intégrée : le lecteur bascule alors sur l'extrait de 30 s, ou passe au titre suivant s'il n'y en a pas. Les liens **Spotify**, **Apple Music**, **SoundCloud** ou **Tidal** ne sont **pas** lisibles directement (pas de flux audio public avec contrôle du volume) : utilise une playlist YouTube / YouTube Music, une playlist Deezer ou des liens audio directs. Le studio te le signale dès que tu colles un lien non reconnu.

> 💡 Dans TikTok LIVE Studio, active **Turn on sound** sur la source **Lien** : la musique et les alertes sortent directement dans le live, sans ouvrir Chrome. L'overlay démarre la lecture automatiquement quand l'hôte autorise l'autoplay ; si le navigateur le bloque, la pilule **Activer le son** s'affiche et un clic lance la musique. La musique est coupée dans l'aperçu d'édition de mise en page (iframe `?editor=1`) pour éviter un double son ; le bloc « Musique en cours » y reste visible avec un exemple.

---

## 🖼️ Logos

- **272 marques incluses** dans `lib/brands.js`, volontairement accessibles : marques **françaises ou très connues en France** (streaming, TV, réseaux sociaux, tech, gaming, mode, sport, auto, food, boissons, commerce, banques, énergie, espace, etc.), avec pour chacune un domaine, une catégorie et des alias de réponses.
- **Résolution des images** (dans l'ordre) :
  1. logo vectoriel **Simple Icons** coloré (115 marques couvertes, SVG 2048 × 2048) ;
  2. **icône du site haute résolution** (`<link rel="icon">` / `apple-touch-icon` / SVG, et icônes du **manifeste web** 192–512 px) ou **favicon Google** (`s2/favicons?domain=…&sz=256`), la plus grande des deux étant retenue ;
  3. **placeholder SVG** coloré avec l'initiale (jamais de logo manquant).
- **Cache** : en local, cache disque dans `data/cache/logos/` (14 jours pour les favicons, 7 jours pour les logos perso par URL). Sur Vercel, le cache est écrit dans `/tmp` (éphémère, propre à chaque instance de fonction) ; le navigateur met aussi les images en cache 24 h. Un **préchauffage en arrière-plan** récupère progressivement les images des marques sans logo Simple Icons au démarrage en local (désactivable avec `NO_PREWARM=1`) ; il n'est pas lancé sur Vercel.
- **Tirage sans répétition** : les logos sont piochés dans un « sac » mélangé ; on ne retombe pas sur le même logo avant d'avoir tout parcouru (et jamais deux fois de suite le même).
- **Logos personnalisés** : dans le studio, ajoute un **nom**, des **réponses alternatives** (séparées par des virgules) et une **image** (fichier png/jpg/webp/gif/svg ou URL `https://…`). Ils rejoignent immédiatement le tirage. En local : `data/custom-logos.json` + `data/uploads/` ; sur Vercel : `/tmp/dtl-data/` (éphémère). Suppression en un clic dans la liste.

> Les marques et logos affichés appartiennent à leurs propriétaires respectifs ; ce projet est un outil de divertissement non officiel.

---

## 🧪 Tester sans être en live

Le studio contient une section **« Tester sans être en live »** :

- **Cadeau de test** : presets prêts à l'emploi (Petit 5 💎, Moyen 25 💎, Gros 150 💎, Légendaire 500 💎) ou champs personnalisés (pseudo, cadeau, diamants, quantité). Tu vois l'alerte, le son, les confettis et la mise à jour du Top cadeaux (la progression n'est pas accélérée par les cadeaux).
- **Message de test** : envoie un message dans le chat (il apparaît dans le fil et peut être une bonne réponse) ou clique sur **« Envoyer la bonne réponse »** (utilise la réponse en cours, visible uniquement dans le studio). Une bonne réponse ne révèle pas le logo : le studio affiche « a trouvé en premier — révélation à la fin du chrono » tant que la manche continue.
- Les boutons du studio (**Nouveau logo**, **Révéler**, **Pause / Reprendre**) pilotent le jeu en direct. Le bouton **↺ Reset** réinitialise le jeu en direct : il repart au logo #1, annule pause / révélation / trouveur et réactive les boutons, sans effacer les classements.

Sur Vercel, ces tests fonctionnent exactement comme en live : ils permettent de vérifier que le studio, l'overlay et le moteur sont bien synchronisés avant de lancer le vrai live.

---

## 🔌 API HTTP (résumé)

Toutes les réponses sont en JSON. Les erreurs renvoient `{ "error": "message en français" }` avec un code 4xx/5xx.

| Méthode | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, mode: 'local', host: 'node' \| 'vercel', node, ws, layoutUpdatedAt }` |
| `GET` | `/api/state?role=control\|overlay` | État complet du jeu (réponse masquée pour `overlay` avant révélation ; champs supplémentaires pour `control`). Inclut `clock`, `events[]`, `settings.layout`, `settings.layoutUpdatedAt` et `serverNow`. Sert aussi de polling sur Vercel. |
| `GET` | `/api/deezer/resolve?url=…` | Résout un lien Deezer (playlist, titre, album ou lien court) → `{ ok, kind, id, title, artist, tracks[] }` (toutes les pistes, lues en entier via YouTube) |
| `GET` | `/api/deezer/preview/:id` | Redirige (302) vers l'URL d'extrait MP3 Deezer **fraîche** du titre (secours 30 s si YouTube indisponible) |
| `GET` | `/api/music/search?q=…` | Recherche YouTube côté serveur → `{ ok, videoId, title, author, duration, durationText, url }` (vidéo complète lisible en intégré) |
| `GET` | `/api/youtube/oembed?v=…` | Titre et auteur d'une vidéo YouTube via oEmbed → `{ ok, videoId, title, author }` (repli pour l'affichage « Musique en cours ») |
| `POST` | `/api/music/next` | Passe à la musique suivante : incrémente `settings.music.skipSeq` et renvoie `{ ok, skipSeq }` |
| `POST` | `/api/connect` | `{ username, apiKey?, sessionId?, ttTargetIdc?, autoReconnect? }` — connexion au live TikTok |
| `POST` | `/api/disconnect` | Déconnexion TikTok |
| `POST` | `/api/game/next` | Lance un nouveau logo |
| `POST` | `/api/game/reveal` | Révèle la réponse manuellement (conserve le premier trouveur et émet l'événement `reveal`) |
| `POST` | `/api/game/pause` | `{ paused?: boolean }` — met en pause / reprend (sans argument : bascule) |
| `POST` | `/api/game/reset` | Réinitialise le jeu en direct : repart au logo #1, annule pause / révélation / trouveur (classements conservés) |
| `POST` | `/api/settings` | Met à jour un ou plusieurs réglages (`roundDuration`, `nextDelay`, `autoNext`, `guessBoardSize`, `startBlur`, `layout`, `username`, `music.*`, `showChat`, `showGiftBoard`, `showGuessBoard`, `background`, `masterVolume`, `tiktok.*`). Toute modification de `layout` (ou des interrupteurs d'affichage) met à jour `layoutUpdatedAt`. |
| `POST` | `/api/leaderboards/reset` | `{ which: 'gifts' \| 'guesses' \| 'stats' \| 'all' }` |
| `POST` | `/api/simulate/guess` | `{ username, message }` — simule un message de chat |
| `POST` | `/api/simulate/gift` | `{ username, giftName, diamonds, count }` — simule un cadeau (renvoie aussi `musicPickEarned` / `musicPickCredits` si le seuil de choix de musique est atteint) |
| `GET` | `/api/logos` | Statistiques + logos personnalisés |
| `POST` | `/api/logos/custom` | `multipart/form-data` : `name`, `aliases`, `image` (fichier) ou `imageUrl` |
| `DELETE` | `/api/logos/custom/:id` | Supprime un logo personnalisé |
| `GET` | `/api/logo-image/:id` | Image du logo (SVG / PNG / ICO / placeholder) |
| `POST` | `/api/sounds/upload` | `multipart/form-data` : `target` (`tier0`…`tier3` ou `win`) + `audio` |
| `POST` | `/api/sounds/url` | `{ target, url }` — lien MyInstant ou `.mp3` direct (résolu côté serveur) |
| `POST` | `/api/sounds/reset` | `{ target }` — revient au son synthétisé |
| `GET` | `/api/resolve-sound?url=…` | Résout une URL MyInstant en URL mp3 directe |
| `GET` | `/api/sound-proxy?url=…` | Proxy audio avec cache mémoire |
| `WS` | `/ws?role=overlay\|control` | **Local (hors Vercel)** : état initial à la connexion, puis `{ type: 'state', … }` à chaque publication et `{ type: 'event', event }` (`newRound`, `found`, `reveal`, `gift`, `musicPlay`…). Sur Vercel, ce WebSocket n'est pas exposé : le studio et l'overlay interrogent `/api/state?role=…` en polling. Les événements sont aussi inclus dans `state.events[]` avec un identifiant unique pour la déduplication. |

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

Sur **VPS Oracle (systemd)**, tout est stocké dans `/var/lib/tiktok-live-cloud` (même arborescence, plus `cloud/` pour `cloud.sqlite`, les vidéos/sons importés et la clé maître `.master.key`). En **Docker**, ce dossier est le volume `tiktok-live-cloud-data` monté sur `/app/data`. Le jeu (`data/`) et TikTok Live Cloud (`data/cloud/`) cohabitent sur le même serveur mais gardent chacun leur stockage.

### Sur Vercel

Aucun stockage externe : l'état du jeu est en mémoire dans chaque instance de fonction, et les fichiers (réglages, classements, uploads, cache logos) sont écrits dans `/tmp/dtl-data/` — propre à l'instance et **éphémère**. Les échanges entre instances passent par le snapshot transporté par le studio et l'overlay à chaque polling/mutation (révision `rev`, réglages, logos personnalisés, sons, événements, classements et chat). Tant qu'au moins un client (studio ou overlay) reste ouvert, la session, la manche en cours et les réglages sont ainsi conservés et partagés même si Vercel change d'instance. Si **toutes** les instances sont recyclées et qu'aucun client n'a gardé le snapshot (inactivité prolongée, redéploiement), le jeu redémarre sur une manche déterministe : reconnecte simplement ton pseudo TikTok dans le studio.

La **composition (mise en page)** est en outre enregistrée dans le navigateur (`localStorage`, clé `dtl-layout-v1`) en plus du serveur, et le studio ou l'overlay la restaure automatiquement si besoin (voir [Mise en page du live](#-mise-en-page-du-live-éditeur-visuel)).

> Les identifiants TikTok sensibles (clé API Euler Stream, cookie `sessionid`) sont enregistrés en clair dans `settings.json` (local) ou `/tmp/dtl-data/settings.json` (Vercel) : ne partage pas ces données et ne les commit pas.

---

## ☁️ Autres déploiements

### Render (serveur unique, sans configuration)

Un blueprint [`render.yaml`](render.yaml) est fourni pour le serveur Node classique :

1. Sur [Render](https://render.com/) : **New** → **Blueprint** → sélectionne le dépôt GitHub. Render lit `render.yaml` et déploie le service Node.
2. Ouvre l'URL HTTPS fournie par Render (`https://ton-service.onrender.com/control`), connecte ton pseudo TikTok et colle `https://ton-service.onrender.com/overlay` dans TikTok LIVE Studio.

> Le plan gratuit de Render met le service en veille après inactivité (le premier chargement peut prendre ~50 s) et le disque est éphémère : réglages, classements et fichiers importés sont perdus à chaque redéploiement/redémarrage. Pour conserver `data/`, ajoute un **disque persistant** (plan payant) monté sur `/opt/render/project/src/data` (ou adapte `DATA_DIR`), ou déploie sur un VPS avec Docker.

### 📡 TikTok Live Cloud sur VPS Oracle (ARM64)

Le tableau de bord **`/cloud`** (diffusion RTMP vers TikTok en continu, bibliothèque vidéo, playlist, soundboard, sessions et journaux) tourne sur un VPS avec **Node.js 24 LTS**, **FFmpeg/ffprobe** et **SQLite** intégré (`node:sqlite`). Il n'est pas disponible sur Vercel (fonctions sans état, sans FFmpeg) : il faut un serveur classique (VPS Oracle, Docker, ou local avec Node 22.13+ et FFmpeg).

#### 1. Créer l'instance Oracle Cloud

1. Sur [oracle.com/cloud](https://www.oracle.com/cloud/free/) : **Compute → Instances → Create instance**.
2. Choisis une image **Ubuntu 24.04 LTS (aarch64 / ARM64)** (ou 22.04) et une forme **VM.Standard.A1.Flex** (Ampere ARM, éligible *Always Free* : 1 à 4 OCPU et 6 à 24 Go de RAM).
3. Ajoute ta clé SSH publique, crée l'instance et note son **IP publique**.
4. Dans la **Security List** du VCN (ou le NSG de l'instance), ouvre les ports :
   - `22/tcp` (SSH, déjà ouvert en général) ;
   - `80/tcp` et `443/tcp` si tu utilises un **domaine avec Caddy** (HTTPS automatique) ;
   - `3000/tcp` uniquement si tu veux accéder à `http://IP:3000/cloud` sans domaine (déconseillé sans HTTPS) — sinon utilise Caddy ou un tunnel SSH.
5. Pour HTTPS : crée un enregistrement DNS **`A`** `live.example.com` → IP publique du VPS (nécessaire pour Let's Encrypt).

#### 2. Déployer en une commande depuis ton PC (recommandé)

Prérequis PC : Node.js ≥ 22.13, OpenSSH (`ssh`/`scp`) et `tar` (inclus sur Windows 10/11, macOS et Linux).

```bash
npm run vps:doctor
npm run vps:deploy -- ubuntu@IP_PUBLIQUE --key ~/.ssh/ta-cle-oracle --domain live.example.com --email toi@example.com
```

Sous Windows PowerShell :

```powershell
npm run vps:doctor
npm run vps:deploy -- ubuntu@IP_PUBLIQUE --key $env:USERPROFILE\.ssh\ta-cle-oracle --domain live.example.com --email toi@example.com
```

L'assistant (**`scripts/oracle.js`**) crée une archive **sans `data/`, `node_modules/`, `.git`, `.env` ni secrets**, l'envoie par `scp`, l'extrait dans `/tmp/tiktok-live-cloud-deploy` puis exécute `deploy/install-oracle.sh` avec `sudo`. Sans `--domain`, Caddy n'est pas installé et Node écoute sur `0.0.0.0:3000`. `--dry-run` affiche les étapes sans se connecter, `--ssh-port` change le port SSH, et `npm run vps:status -- ubuntu@IP` affiche l'état systemd + `/api/cloud/health`.

#### 3. Ou manuellement, directement sur le VPS

Copie le projet sur le VPS (`git clone` ou `scp`), puis :

```bash
# Sans domaine (accès par IP:3000 ou tunnel SSH)
sudo bash deploy/install-oracle.sh

# Avec Caddy + HTTPS automatique Let's Encrypt
sudo DOMAIN=live.example.com ACME_EMAIL=toi@example.com bash deploy/install-oracle.sh
```

Le script est **idempotent** : relance-le pour mettre à jour l'application sans effacer les données ni les secrets.

**Ce que fait `deploy/install-oracle.sh` :**

- installe **Node.js 24 LTS** (dépôt NodeSource) s'il manque, ainsi que **FFmpeg/ffprobe**, `rsync` et `openssl` ;
- crée l'utilisateur système `tiktok-live` et les dossiers :
  - application : `/opt/tiktok-live-cloud` ;
  - données persistantes : `/var/lib/tiktok-live-cloud` (SQLite `cloud.sqlite`, vidéos, sons, réglages, cache) ;
  - configuration : `/etc/tiktok-live-cloud/tiktok-live-cloud.env` (`chmod 600`, propriétaire `root`) ;
- génère automatiquement `CLOUD_ADMIN_TOKEN` et `CLOUD_SECRET` s'ils sont absents (ou conserve la clé maître `cloud/.master.key` existante), sans jamais les écraser, et détecte `OCI_REGION` depuis le service de métadonnées Oracle ;
- installe et active **`deploy/tiktok-live-cloud.service`** : démarrage au boot, `Restart=always`, arrêt propre de FFmpeg/SQLite, `ProtectSystem=strict`, `PrivateTmp`, `NoNewPrivileges` et seul `/var/lib/tiktok-live-cloud` est inscriptible ;
- si `DOMAIN` est fourni : installe **Caddy** (HTTPS Let's Encrypt automatique, WebSocket et gros uploads relayés) et limite Node à `127.0.0.1:3000` ;
- vérifie `/api/cloud/health` (`ok: true`, `ffmpeg: true`, `ffprobe: true`).

#### 4. Se connecter au tableau de bord `/cloud`

```bash
sudo grep '^CLOUD_ADMIN_TOKEN=' /etc/tiktok-live-cloud/tiktok-live-cloud.env
```

Ouvre `https://live.example.com/cloud?token=LE_JETON` : la page mémorise le jeton pour la session, le retire immédiatement de la barre d'adresse et l'envoie à l'API. Le serveur vérifie le jeton, pose un cookie de session **`HttpOnly` / `SameSite=Strict`** valable 7 jours (marqué `Secure` derrière HTTPS), puis tu restes connecté. Le jeton n'est jamais écrit dans le HTML ni dans les journaux. La page de connexion de `/cloud` accepte aussi le jeton. Sans domaine : `http://IP:3000/cloud?token=…`, tunnel SSH `ssh -i <clé> -L 3000:127.0.0.1:3000 ubuntu@IP` puis `http://localhost:3000/cloud`, ou ouverture du port 3000 dans Oracle Cloud.

Dans `/cloud` :

1. **Serveur Oracle Cloud** : vérifie l'état, l'uptime, FFmpeg/ffprobe et l'infrastructure.
2. **Diffusion & encodage** : colle l'**URL RTMP** et la **clé de stream** de ta session TikTok LIVE. Elles sont **chiffrées AES-256-GCM côté serveur** (`CLOUD_SECRET`), jamais renvoyées au navigateur, jamais journalisées ni affichées dans le HTML. Sur Ampere A1, 1500 à 3000 kbps suffisent.
3. **Vidéos** : importe tes vidéos (normalisées en H.264/AAC 1080×1920 30 fps), construis la playlist (coupes, fondus enchaînés) et règle le mode de diffusion.
4. **Sons** : ajoute tes sons de soundboard (mixés dans le flux par FFmpeg).
5. Clique sur **Démarrer** : le statut ne passe à **LIVE** que lorsque FFmpeg confirme l'envoi d'images (`frame > 0` et temps de sortie > 0). En cas de coupure, FFmpeg redémarre automatiquement (jusqu'à `CLOUD_MAX_RESTARTS`) avec un délai progressif.

#### 5. Variables d'environnement du serveur

Le fichier `/etc/tiktok-live-cloud/tiktok-live-cloud.env` (ou `.env` pour Docker) accepte les variables de `.env.example` :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Port et interface d'écoute HTTP/WebSocket (`127.0.0.1` derrière Caddy). |
| `DATA_DIR` | `data/` (local) | Dossier persistant (SQLite, vidéos, sons, réglages). VPS : `/var/lib/tiktok-live-cloud`, Docker : `/app/data`. |
| `CLOUD_ADMIN_TOKEN` | vide | Jeton admin de `/cloud` et `/api/cloud/*` (en-tête `X-Cloud-Token`, `?token=` ou cookie). Vide = accès libre. **Généré par l'installateur.** |
| `CLOUD_SECRET` | vide | Clé maître AES-256-GCM des identifiants TikTok. Vide = clé aléatoire dans `DATA_DIR/cloud/.master.key`. **Ne plus la changer une fois les identifiants enregistrés.** |
| `OCI_HOST` / `OCI_REGION` | hôte / vide | Identité affichée dans la carte Infrastructure de `/cloud`. Détectée automatiquement sur Oracle. |
| `CLOUD_MAX_VIDEO_MB` / `CLOUD_MAX_SOUND_MB` | `1024` / `25` | Taille maximale d'upload (vidéo / son). |
| `CLOUD_TRANSCODE_THREADS` / `CLOUD_TRANSCODE_PRESET` | `1` / `veryfast` | Threads et preset pour la normalisation des vidéos importées. |
| `CLOUD_FFMPEG_THREADS` | `0` (auto) | Threads du FFmpeg de diffusion. |
| `CLOUD_START_TIMEOUT_MS` / `CLOUD_STALL_TIMEOUT_MS` | `25000` / `15000` | Délais avant de considérer le démarrage ou le flux bloqué. |
| `CLOUD_STOP_GRACE_MS` / `CLOUD_MAX_RESTARTS` | `4000` / `10` | Arrêt propre de FFmpeg et nombre maximal de redémarrages consécutifs. |
| `FFMPEG_PATH` / `FFPROBE_PATH` | vide | Chemins explicites des binaires (sinon `ffmpeg`/`ffprobe` du `PATH`). |
| `SIGN_API_KEY` / `EULER_API_KEY` | vide | Clé API Euler Stream optionnelle pour la connexion TikTok du studio. |

#### 6. API cloud (résumé)

Toutes les routes `/api/cloud/*` (sauf `/health`) exigent `CLOUD_ADMIN_TOKEN` si configuré, via `X-Cloud-Token: …`, `?token=…` ou le cookie de session. Les secrets RTMP ne figurent jamais dans les réponses (seulement `hasRtmpUrl` / `hasStreamKey`).

| Méthode | Route | Rôle |
| --- | --- | --- |
| `GET` | `/api/cloud/health` | Santé publique : `{ ok, ffmpeg, ffprobe, engine, live }`. |
| `GET` | `/api/cloud/status` | Snapshot complet (moteur, réglages, vidéos, sons, serveur, sessions, événements). |
| `POST` | `/api/cloud/auth` | Vérifie le jeton et pose le cookie de session. |
| `PATCH` | `/api/cloud/config` | Enregistre l'URL RTMP / clé de stream / nom du flux (chiffrés). |
| `PATCH` | `/api/cloud/settings` | Réglages de diffusion (résolution, débit, playlist, auto-restart…). |
| `POST` | `/api/cloud/stream/start\|stop\|restart` | Démarre, arrête ou redémarre FFmpeg. |
| `POST` | `/api/cloud/videos` | Upload vidéo (`multipart`, champ `video`) → normalisation en tâche de fond. |
| `PATCH`/`DELETE` | `/api/cloud/videos/:id` | Renomme / supprime une vidéo. |
| `POST` | `/api/cloud/sounds` | Upload son (`multipart`, champ `audio`). |
| `POST` | `/api/cloud/soundboard/:id/play` | Joue un son dans le flux (mixage PCM). |
| `GET` | `/api/cloud/sessions` | Historique des sessions de diffusion. |
| `WS` | `/ws/cloud` | Mises à jour temps réel du snapshot (authentifié par jeton ou cookie). |

#### 7. Exploitation au quotidien

```bash
sudo systemctl status tiktok-live-cloud       # état du service
sudo journalctl -u tiktok-live-cloud -f       # journaux en direct
sudo systemctl restart tiktok-live-cloud      # redémarrage (coupe FFmpeg proprement)
curl -fsS http://127.0.0.1:3000/api/cloud/health
```

- **Mise à jour** : renvoie le projet (`npm run vps:deploy -- …` ou `git pull`) puis relance `sudo bash deploy/install-oracle.sh`. Les données dans `/var/lib/tiktok-live-cloud` et le fichier d'environnement sont conservés.
- **Sauvegarde** : copie `/var/lib/tiktok-live-cloud` (et `/etc/tiktok-live-cloud/tiktok-live-cloud.env` pour `CLOUD_SECRET`). Sans `CLOUD_SECRET`, les identifiants RTMP restent dans `cloud/.master.key` du même dossier de données.
- **Disque** : les vidéos importées vivent dans `/var/lib/tiktok-live-cloud/cloud/videos` ; surveille l'espace (`df -h`) et supprime les vidéos inutiles depuis `/cloud`.
- **Docker sur le VPS** : voir la section suivante (même application, même `.env`).

### Docker / Docker Compose (VPS)

Le `Dockerfile` utilise **Node 24** (Debian slim) avec **FFmpeg/ffprobe** installés, un utilisateur non-root, `tini` pour les signaux et un `HEALTHCHECK` sur `/api/cloud/health`. Avec Compose, l'application et un reverse proxy **Caddy HTTPS** optionnel sont fournis :

```bash
cp .env.example .env
# Renseigne CLOUD_ADMIN_TOKEN et CLOUD_SECRET dans .env (npm run vps:secrets)

# Accès local / tunnel SSH sur 127.0.0.1:3000
docker compose up -d --build

# Avec domaine pointé sur le VPS et ports 80/443 ouverts (Caddy + Let's Encrypt)
# Renseigne TIKTOK_DOMAIN=live.example.com dans .env puis :
docker compose --profile https up -d --build
```

Ouvrir `https://live.example.com/cloud?token=LE_JETON` (ou `http://127.0.0.1:3000/cloud` via tunnel SSH). Pour exposer directement le port 3000 sans Caddy, mets `CLOUD_BIND=0.0.0.0` dans `.env` et ouvre `3000/tcp` dans Oracle Cloud. Les données sont conservées dans le volume nommé `tiktok-live-cloud-data` (`/app/data`). Sans Compose :

```bash
docker build -t devine-le-logo .
docker run -d --name tiktok-live-cloud --env-file .env -p 127.0.0.1:3000:3000 \
  -v tiktok-live-cloud-data:/app/data --restart unless-stopped devine-le-logo
```

---

## 🛠️ Dépannage

| Problème | Solution |
| --- | --- |
| Sur Vercel, le jeu est revenu au logo #1 et TikTok est déconnecté | L'instance de fonction a été redémarrée par Vercel (inactivité, redéploiement…). Reconnecte ton pseudo TikTok dans le studio ; garde l'overlay ou le studio ouvert pendant le live pour maintenir l'instance active. La composition (mise en page) est elle restaurée automatiquement depuis le navigateur. |
| Sur Vercel, toutes les pages renvoient 500 `FUNCTION_INVOCATION_FAILED` | Ouvre Vercel → Deployments → dernier déploiement → **Runtime Logs** pour lire l'erreur, puis **Redeploy**. Le dépôt exporte maintenant directement l'application Express sur Vercel (plus de dépendance à `http.Server.listen` ni aux WebSockets) et charge `tiktok-live-connector` uniquement à la demande lors de la connexion TikTok : `/api/health`, `/control` et `/overlay` doivent répondre 200 même sans connexion TikTok. |
| Le build Vercel échoue avec `unused_function` ou une erreur de schéma `vercel.json` | Vérifie que `vercel.json` contient bien `"framework": "express"`, que `functions` cible `server.js` et que `includeFiles` est bien une **chaîne** (`"public/**"`, déjà configuré dans le dépôt) — un tableau est refusé par le schéma Vercel. Les pages `views/` sont ajoutées automatiquement par le preset Express. |
| Ma composition (positions des blocs) revient aux valeurs par défaut sur Vercel | Vérifie que tu ouvres le studio et l'overlay sur la **même adresse** (le `localStorage` est propre au domaine) et que le navigateur n'est pas en navigation privée / stockage vidé. La composition est renvoyée au serveur dès que le studio ou l'overlay se charge ; tu peux vérifier `settings.layoutUpdatedAt` dans `/api/state`. |
| 404 « La page n'existe pas » sur Vercel après un redéploiement | Vérifie que le dernier commit est bien déployé (Vercel → Deployments → **Redeploy** si besoin), puis ouvre l'URL de **production** (`/`, `/control` ou `/overlay`). Les pages sont désormais dans `views/` et servies par des routes explicites ; vide aussi le cache du navigateur. |
| « La page n'existe pas » quand je clique sur les boutons en local | La page a été ouverte sans serveur (fichier `views/index.html` en double-clic, Live Server, aperçu statique). Lance `npm start` puis ouvre **`http://localhost:3000`**, ou utilise l'URL Vercel de production. |
| Erreur 401 « Anonymous access is not available » / « x-api-key » | TikTok exige une **clé API Euler Stream gratuite** depuis ce réseau (surtout sur Vercel). Crée-la sur [eulerstream.com](https://www.eulerstream.com/), colle-la dans le champ **Clé API Euler Stream** de la carte *Connexion TikTok LIVE* puis reconnecte-toi. Si tu avais déjà tenté une connexion sans clé, le serveur réinitialise automatiquement le client pour prendre la nouvelle clé en compte. |
| « Ce compte n'est pas en live actuellement » | Lance ton live TikTok **avant** de te connecter, vérifie le pseudo (sans `@`), puis reconnecte-toi. |
| « Limite de signatures TikTok atteinte » | Ajoute une **clé API Euler Stream** gratuite (compte sur [eulerstream.com](https://www.eulerstream.com/)) dans le champ **Clé API Euler Stream** de la carte *Connexion TikTok LIVE*. |
| La connexion TikTok échoue ou se coupe | Vérifie ta connexion internet, laisse « Reconnexion automatique » cochée. En cas de blocage réseau, renseigne aussi les cookies `sessionid` / `tt-target-idc` (optionnels) dans les options avancées. Le pseudo saisi est mémorisé dans les réglages. |
| Le lien ne s'affiche pas dans TikTok LIVE Studio | L'URL doit être **HTTPS**, publique et accessible depuis la machine du live. `localhost` ne fonctionne pas dans le lecteur de LIVE Studio (utilise Vercel, un tunnel ou un hébergement). Vérifie aussi la résolution personnalisée **1080 × 1920**. |
| Pas de son dans l'overlay (ou dans le live) | Vérifie d'abord le **Volume général** dans l'onglet *Audio* du studio. Dans TikTok LIVE Studio, active **Turn on sound** sur la source *Lien* (OBS : **Contrôler l'audio via OBS** sur la source navigateur). L'overlay démarre le son automatiquement quand l'hôte autorise l'autoplay ; si la pilule **Activer le son** apparaît sur l'overlay, le navigateur l'a bloqué : clique une fois dessus (OBS : clic droit → **Interact**). |
| J'entends la musique sur mon PC pendant le live | La page overlay ne peut pas couper un retour audio décidé par l'application hôte. Dans TikTok LIVE Studio, désactive le **monitoring audio** de la source *Lien* dans le mixeur (le son continue d'être envoyé au live via **Turn on sound**). Dans OBS, active **Contrôler l'audio via OBS** et coupe le monitoring (icône haut-parleur / *Advanced Audio Properties* → Monitoring désactivé). Ne coupe pas le son de Windows pour autant : cela peut aussi couper l'audio capturé par l'application. |
| Le son ne sort pas quand le son de mon PC est coupé | Couper le son de Windows coupe évidemment tes haut-parleurs, mais tu peux quand même envoyer le son au live : dans TikTok LIVE Studio, la source *Lien* avec **Turn on sound** capture le son de la page directement ; dans OBS, coche **Contrôler l'audio via OBS** sur la source navigateur, ou ajoute la page **`/audio`** comme source séparée (et ouvre l'overlay avec `?mute=1` pour éviter un double son). |
| La musique de fond ne se lance pas | Vérifie que **Activer la musique dans l'overlay** est coché, que le volume général et le volume de la musique ne sont pas à 0 % et clique sur **▶ Écouter un aperçu** (onglet *Audio*) pour tester. Si un lien YouTube / Deezer / audio échoue, la **musique intégrée** prend automatiquement le relais (option « Musique intégrée en secours si le lien échoue », activée par défaut) ; tu peux aussi coller `builtin` pour l'utiliser directement. Pour YouTube : la vidéo doit exister et autoriser la lecture intégrée. Pour Deezer : vérifie que le lien est bien une playlist / un titre public ; chaque titre est recherché sur YouTube puis lu en entier (extrait 30 s en secours, puis titre suivant). Les liens Spotify / Apple Music / SoundCloud / Tidal ne sont pas lisibles directement. Dans LIVE Studio, active **Turn on sound** sur la source *Lien* (OBS : **Contrôler l'audio via OBS**). |
| Le nom de la musique en cours ne s'affiche pas | Le bloc **Musique en cours** n'apparaît que lorsqu'une musique est active (lien valide + « Activer la musique dans l'overlay » coché + volume > 0) et que le bloc n'est pas masqué dans l'onglet **Habillage** (œil 👁 sur la ligne « Musique en cours »). Vérifie aussi que l'overlay n'est pas ouvert avec `?mute=1` (dans ce cas il ne lit pas la musique). |
| Les titres Deezer ne se lisent qu'en extrait de 30 s | YouTube n'a pas trouvé de vidéo lisible en intégré pour ce titre (ou la recherche a échoué momentanément) : le lecteur bascule sur l'extrait officiel Deezer de 30 s. Vérifie la connexion internet et que `/api/music/search?q=Artiste+Titre` répond bien ; tu peux passer au titre suivant avec **⏭ Musique suivante**. |
| Le cadeau ne déclenche pas le choix de la musique | Vérifie que le champ **Cadeau pour choisir la musique (pièces)** est réglé sur un nombre > 0 (50 par défaut) et que **Activer la musique dans l'overlay** est coché. Le cadeau doit atteindre le seuil en pièces (💎 × quantité) ; le viewer doit ensuite écrire son choix dans son **prochain message** (nom du titre, lien YouTube ou Deezer). Le seuil et les viewers en attente sont visibles sur l'overlay et dans la ligne de statut du studio. |
| Le lien de playlist Deezer est refusé | Colle l'URL complète ouverte dans Deezer (`https://www.deezer.com/fr/playlist/1234567890`), ou le lien de partage `https://link.deezer.com/...` (résolu automatiquement par le serveur). Une playlist privée ou supprimée renvoie « introuvable » ; une playlist vide ou sans piste lisible n'affiche rien. |
| Upload refusé sur Vercel (« Fichier trop volumineux ») | La limite est de **4 Mo** sur Vercel (4,5 Mo de corps HTTP max). Compresse l'image ou le son, ou héberge-le derrière une URL (`imageUrl` / lien audio). |
| Un logo est un simple carré coloré avec une lettre | La marque n'a pas de logo Simple Icons et la récupération favicon/icône du site a échoué (site injoignable ou sans icône). Réessaie plus tard (cache 14 jours) ou ajoute l'image en logo personnalisé. |
| Le logo reste flou / pixelisé trop longtemps | Ajuste **Durée de révélation** et **Floutage / pixelisation de départ** (essaie 100 % pour un rendu extrême) dans les réglages. |
| L'overlay est flou dans TikTok LIVE Studio (mais net dans le navigateur) | C'est un problème de mise à l'échelle de la source, pas de l'overlay. Dans LIVE Studio : clic droit sur la source *Lien* → **Modifier / Propriétés** → coche **Résolution personnalisée** → largeur `1080`, hauteur `1920` (la valeur par défaut 800 × 600 est agrandie et devient floue) → valide. Puis clic droit → **Plein écran** → **Ajuster à l'écran** (jamais *Étirer*, qui déforme et floute) → ne redimensionne pas la source à la souris. Côté vidéo : Réglages → Vidéo → **30 FPS** et qualité **Automatique** (ou élevée). L'overlay lui-même n'utilise plus `transform: scale()` (mise à l'échelle en CSS `zoom`, rendu 1:1 à 1080 × 1920, canvas logo 2048 × 2048, sans `backdrop-filter` ni scanlines) et affiche un bandeau d'alerte si la source est plus petite que 1080 × 1920. Si l'image reste douce pour les spectateurs, baisse le bitrate/la qualité d'encodage de LIVE Studio ou passe par OBS. |
| Le logo est flou / pixelisé au début de la manche | C'est le principe du jeu : le logo se dé-pixelise progressivement. Ajuste **Floutage / pixelisation de départ** (0 % = net dès le départ) et **Durée de révélation** dans l'onglet *Réglages* du studio. |
| Les blocs de l'overlay ne sont pas là où je veux | Ouvre la carte **Mise en page du live** du studio : glisse les blocs à la souris, règle leur taille ou utilise **Tout réinitialiser**. |
| Le port 3000 est déjà utilisé | Lance avec `PORT=4000 npm start` (PowerShell : `$env:PORT=4000; npm start`). |
| L'overlay affiche « Reconnexion à l'overlay… » | Le serveur (local) est momentanément injoignable ou l'instance Vercel redémarre. Le studio et l'overlay retentent automatiquement (WebSocket en local, polling `/api/state` sur Vercel) ; le badge n'apparaît que si aucun état n'arrive pendant plus de ~2,5 s. Vérifie `/api/health`. |
| `/cloud` affiche « Le moteur cloud nécessite Node.js 22.13+ (24 LTS recommandé) avec FFmpeg et SQLite » | Le serveur tourne avec un Node trop ancien ou sans `node:sqlite`. Installe **Node.js 24 LTS** et **FFmpeg/ffprobe** (ou utilise `deploy/install-oracle.sh` / l'image Docker fournie), puis redémarre. Vérifie `curl -fsS http://127.0.0.1:3000/api/cloud/health` (`ffmpeg: true`, `ffprobe: true`). Sur Vercel, `/cloud` n'est pas disponible : utilise le VPS Oracle. |
| `npm run vps:deploy` échoue (SSH, clé ou sudo) | Vérifie l'IP publique, l'utilisateur (`ubuntu` par défaut sur Oracle Ubuntu), le chemin de la clé (`--key ~/.ssh/…`, droits `600`) et le port SSH (`--ssh-port`). Teste d'abord `ssh -i <clé> ubuntu@IP`. L'utilisateur `ubuntu` Oracle dispose de `sudo` sans mot de passe ; sinon lance l'installation manuellement sur le VPS (`sudo bash deploy/install-oracle.sh`). |
| Le service `tiktok-live-cloud` redémarre en boucle ou ne démarre pas | Consulte `sudo journalctl -u tiktok-live-cloud -n 80 --no-pager`. Vérifie que le port 3000 est libre (`sudo ss -ltnp | grep 3000`), que `/var/lib/tiktok-live-cloud` appartient à `tiktok-live` et que le fichier `/etc/tiktok-live-cloud/tiktok-live-cloud.env` est lisible par root. `sudo systemctl restart tiktok-live-cloud` puis `curl -fsS http://127.0.0.1:3000/api/cloud/health`. |
| `/cloud` renvoie 401 « Authentification administrateur requise » | `CLOUD_ADMIN_TOKEN` est défini : récupère-le avec `sudo grep '^CLOUD_ADMIN_TOKEN=' /etc/tiktok-live-cloud/tiktok-live-cloud.env` et ouvre `/cloud?token=LE_JETON` (ou saisis-le sur la page de connexion). Pour désactiver l'authentification, vide la variable puis redémarre le service. |
| Le statut reste « hors ligne » / FFmpeg s'arrête | Vérifie `/api/cloud/health` et les événements dans `/cloud`. Assure-toi que l'URL RTMP et la clé de stream sont celles d'un live TikTok **démarré**, que `ffmpeg -version` et `ffprobe -version` fonctionnent, et que le serveur a assez de CPU/disque. En cas de coupure réseau, FFmpeg redémarre seul (jusqu'à `CLOUD_MAX_RESTARTS`). |
| Caddy n'obtient pas de certificat HTTPS | L'enregistrement DNS `A` du domaine doit pointer vers l'IP publique du VPS **avant** de lancer l'installation, et les ports **80 et 443** doivent être ouverts dans la Security List Oracle (et côté pare-feu de l'instance). Consulte `sudo journalctl -u caddy -f`, puis relance `sudo DOMAIN=… ACME_EMAIL=… bash deploy/install-oracle.sh`. |

---

## 🗂️ Structure du projet

```
├── server.js              # Express + WebSocket + API + moteur du jeu + TikTok + API cloud
├── vercel.json            # preset Express, redirections, configuration de la fonction
├── Dockerfile             # image Docker Node 24 + FFmpeg (TikTok Live Cloud)
├── docker-compose.yml     # pile Docker (application + Caddy HTTPS optionnel)
├── .env.example           # variables d'environnement documentées (à copier en .env)
├── deploy/
│   ├── install-oracle.sh  # installation / mise à jour VPS Oracle (Node, FFmpeg, systemd, Caddy)
│   ├── tiktok-live-cloud.service  # unité systemd (redémarrage auto, durcissement)
│   └── Caddyfile          # reverse proxy HTTPS pour Docker Compose (profil https)
├── scripts/
│   └── oracle.js          # npm run vps:doctor / vps:secrets / vps:deploy / vps:status
├── lib/
│   ├── brands.js          # 272 marques françaises / connues en France (nom, domaine, catégorie, alias)
│   ├── logos.js           # registre, tirage sans répétition, images + cache, logos perso
│   ├── game.js            # moteur du jeu (phases, progression, réponses, classements, events)
│   ├── pixel.js           # échelle de floutage 0–100 % → taille de bloc + courbe de dé-pixelisation (rapide puis lente)
│   ├── tiktok.js          # connexion TikTok LIVE (chat, cadeaux, likes, reconnexion, clé Euler)
│   ├── sounds.js          # paliers, résolution MyInstant, proxy audio
│   ├── deezer.js          # résolution des liens Deezer (playlists, albums, titres, extraits 30 s)
│   ├── youtube.js         # recherche YouTube serveur (titres complets) + résolution des choix de musique
│   ├── store.js           # réglages + persistance disque + layoutUpdatedAt
│   ├── state.js           # construction de l'état client + interpolation (clock)
│   ├── event-log.js       # événements récents avec identifiants uniques
│   ├── blobstore.js       # stockage des fichiers importés (disque + cache mémoire)
│   ├── redis-keys.js      # constantes historiques (non utilisées sans stockage externe)
│   ├── usernames.js       # nettoyage du pseudo TikTok
│   ├── util.js            # utilitaires (normalisation, slug, fetch sécurisé anti-SSRF…)
│   └── cloud/
│       ├── index.js       # CloudManager : config, secrets, snapshot, diffusion, auth admin
│       ├── engine.js      # moteur FFmpeg : playlist, fondus, reconnexion, santé du flux
│       ├── db.js          # SQLite (node:sqlite) : réglages, vidéos, sons, sessions, événements
│       ├── videos.js      # import et normalisation H.264/AAC 1080×1920 30 fps + miniatures
│       ├── sounds.js      # décodage PCM du soundboard (mixage dans FFmpeg)
│       ├── secrets.js     # chiffrement AES-256-GCM des identifiants TikTok
│       ├── bin.js         # détection ffmpeg / ffprobe (système, env ou binaires statiques)
│       ├── metrics.js     # CPU, RAM, disque, uptime
│       └── probe.js       # analyse ffprobe des médias importés
├── views/
│   ├── index.html         # page d'accueil (démo animée, guide, FAQ)
│   ├── control.html       # studio de contrôle + éditeur visuel de mise en page
│   ├── overlay.html       # overlay live 1080 × 1920 (canvas logo 2048 × 2048)
│   ├── cloud.html         # tableau de bord TikTok Live Cloud (/cloud)
│   └── audio.html         # page audio seule
├── public/
│   ├── css/               # landing.css, control.css, overlay.css, cloud.css
│   ├── js/                # pixel.js, audio.js, music.js, server-check.js, overlay.js, control.js, landing.js, cloud.js
│   └── favicon.svg
├── data/                  # généré à l'exécution en local (ignoré par git)
├── render.yaml            # blueprint Render (serveur unique)
└── package.json
```

---

## ⚠️ Avertissements

- Projet **non officiel**, sans lien avec TikTok. Il s'appuie sur la bibliothèque open source `tiktok-live-connector` ; TikTok peut modifier son API à tout moment et limiter/restreindre les connexions. Utilise-le dans le respect des conditions d'utilisation de TikTok et des droits des marques.
- Les logos et marques affichés appartiennent à leurs propriétaires respectifs ; ils sont utilisés ici à des fins de jeu/divertissement.
- N'expose pas ton studio de contrôle publiquement sans protection : toute personne connaissant l'URL `/control` peut piloter le jeu et voir la réponse en cours. Si besoin, place une authentification (Basic Auth, Cloudflare Access, VPN…) devant `/control` et `/api/*` côté proxy.
- Sur Vercel, l'état du jeu et les fichiers importés ne sont pas persistants : un redémarrage d'instance remet le jeu à zéro, à l'exception de la composition (mise en page) restaurée depuis le navigateur (voir [Déployer sur Vercel](#-déployer-sur-vercel)).
- La musique Deezer utilise l'API publique Deezer (sans compte ni clé) pour la liste des titres et les **extraits officiels de 30 s** de secours ; la lecture complète des titres Deezer et des choix des viewers s'appuie sur la recherche et la lecture **YouTube** intégrée (sans clé API). Utilise ce projet dans le respect des conditions d'utilisation de YouTube, Deezer et TikTok.

## 📄 Licence

MIT
