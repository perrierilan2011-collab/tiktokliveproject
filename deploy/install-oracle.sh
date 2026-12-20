#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# TikTok Live Cloud — installation / mise à jour sur VPS Oracle Cloud (Ubuntu).
#
# Usage depuis la racine du projet :
#   sudo bash deploy/install-oracle.sh
#   sudo DOMAIN=live.example.com ACME_EMAIL=moi@example.com bash deploy/install-oracle.sh
#
# Ce script :
#   1. installe Node.js 24 LTS (ou vérifie Node >= 22.13) et FFmpeg/ffprobe ;
#   2. copie l'application dans /opt/tiktok-live-cloud et installe les dépendances ;
#   3. crée l'utilisateur système tiktok-live et le dossier de données persistant
#      /var/lib/tiktok-live-cloud ;
#   4. génère /etc/tiktok-live-cloud/tiktok-live-cloud.env (droits 600) avec des
#      secrets aléatoires, sans écraser ceux déjà présents ;
#   5. active le service systemd tiktok-live-cloud (démarrage auto + redémarrage) ;
#   6. si DOMAIN est fourni : installe Caddy et publie le tableau de bord en HTTPS ;
#   7. vérifie /api/cloud/health.
#
# Variables optionnelles : DOMAIN, ACME_EMAIL, PORT, OCI_HOST, OCI_REGION,
# NODE_MAJOR (24 par défaut), APP_DIR, DATA_DIR, ENV_DIR.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

APP_NAME="tiktok-live-cloud"
SERVICE_NAME="${APP_NAME}"
SERVICE_USER="tiktok-live"
APP_DIR="${APP_DIR:-/opt/tiktok-live-cloud}"
DATA_DIR="${DATA_DIR:-/var/lib/tiktok-live-cloud}"
ENV_DIR="${ENV_DIR:-/etc/tiktok-live-cloud}"
ENV_FILE="${ENV_DIR}/${APP_NAME}.env"
SERVICE_DIR="${SERVICE_DIR:-/etc/systemd/system}"
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
NODE_MAJOR="${NODE_MAJOR:-24}"
DOMAIN="${DOMAIN:-}"
ACME_EMAIL="${ACME_EMAIL:-}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

log()  { printf '\033[1;35m[tiktok-live-cloud]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[tiktok-live-cloud]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[tiktok-live-cloud] ERREUR :\033[0m %s\n' "$*" >&2; exit 1; }

# ── Vérifications préalables ────────────────────────────────────────────────
[ "$(id -u)" -eq 0 ] || die "Lance ce script avec sudo : sudo bash deploy/install-oracle.sh"
[ -f "${SRC_DIR}/server.js" ] && [ -f "${SRC_DIR}/package.json" ] || die "Lance le script depuis le dossier du projet (server.js introuvable)."
command -v apt-get >/dev/null 2>&1 || die "Distribution non prise en charge : ce script cible Ubuntu/Debian (apt)."

# Garde-fous sur les chemins (surcharges possibles via l'environnement).
for path in "$APP_DIR" "$DATA_DIR" "$ENV_DIR" "$SERVICE_DIR" "$CADDYFILE"; do
  [[ "$path" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "Chemin invalide (absolu, sans espaces ni caractères spéciaux) : $path"
  [ "$path" != "/" ] || die "Chemin interdit : /"
  [[ "$path" != *"/../"* && "$path" != *"/.." ]] || die "Chemin interdit (..) : $path"
done
[ "$APP_DIR" != "$DATA_DIR" ] || die "APP_DIR et DATA_DIR doivent être différents."
[ "$APP_DIR" != "$ENV_DIR" ] || die "APP_DIR et ENV_DIR doivent être différents."
[ "$APP_DIR" != "$SERVICE_DIR" ] || die "APP_DIR et SERVICE_DIR doivent être différents."
[[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || die "NODE_MAJOR invalide : $NODE_MAJOR"

if [ -n "$DOMAIN" ]; then
  [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "DOMAIN invalide : $DOMAIN (ex. live.example.com, sans https:// ni slash)."
fi
if [ -n "$ACME_EMAIL" ]; then
  [[ "$ACME_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "ACME_EMAIL invalide : $ACME_EMAIL"
fi

# ── 1. Paquets système, Node.js et FFmpeg ───────────────────────────────────
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local major minor
  major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  minor="$(node -p 'Number(process.versions.node.split(".")[1])' 2>/dev/null || echo 0)"
  [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 13 ]; }
}

log "Installation des paquets de base (FFmpeg, rsync, outils TLS)…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg ffmpeg rsync openssl >/dev/null

if ! node_ok; then
  log "Installation de Node.js ${NODE_MAJOR}.x LTS (dépôt NodeSource)…"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node_ok || die "Node.js >= 22.13 est requis (node:sqlite intégré). Version détectée : $(node -v 2>/dev/null || echo aucune)."
NODE_BIN="$(command -v node)"
log "Node.js $(node -v) ($NODE_BIN) et FFmpeg $(ffmpeg -version 2>/dev/null | awk 'NR==1{print $3}') prêts."

# ── 2. Utilisateur système et dossiers ──────────────────────────────────────
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  log "Création de l'utilisateur système ${SERVICE_USER}…"
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
install -d -m 0755 "$APP_DIR"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$DATA_DIR"
install -d -m 0750 -o root -g root "$ENV_DIR"

# ── 3. Configuration /etc/tiktok-live-cloud/tiktok-live-cloud.env ───────────
if [ ! -s "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<'EOF'
# Configuration TikTok Live Cloud — générée par deploy/install-oracle.sh
# Modifie ces valeurs puis : sudo systemctl restart tiktok-live-cloud
EOF
fi
chown root:root "$ENV_FILE"
chmod 600 "$ENV_FILE"

get_env() {
  local key="$1" line=""
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  printf '%s' "${line#*=}"
}

set_env() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  grep -v -E "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
}

if [ -z "${PORT:-}" ]; then
  PORT="$(get_env PORT)"
  PORT="${PORT:-3000}"
fi
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] \
  || die "PORT invalide : $PORT (attendu : 1 à 65535)"

# Derrière Caddy (DOMAIN fourni), Node n'écoute que sur la boucle locale.
if [ -n "$DOMAIN" ]; then
  BIND_HOST="127.0.0.1"
elif [ -n "${HOST:-}" ]; then
  BIND_HOST="$HOST"
else
  BIND_HOST="$(get_env HOST)"
  BIND_HOST="${BIND_HOST:-0.0.0.0}"
fi
[[ "$BIND_HOST" =~ ^[A-Za-z0-9.:_-]+$ ]] || die "HOST invalide : $BIND_HOST"

detect_region() {
  if [ -n "${OCI_REGION:-}" ]; then printf '%s' "$OCI_REGION"; return; fi
  local meta
  meta="$(curl -fsS --max-time 2 -H 'Authorization: Bearer Oracle' \
    http://169.254.169.254/opc/v2/instance/ 2>/dev/null || true)"
  if [ -n "$meta" ]; then
    printf '%s' "$meta" | sed -n 's/.*"region"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
  fi
}
REGION="$(detect_region)"
HOSTNAME_VALUE="${OCI_HOST:-$(hostname -f 2>/dev/null || true)}"
[ -n "$HOSTNAME_VALUE" ] || HOSTNAME_VALUE="$(hostname 2>/dev/null || echo vps-oracle)"

set_env NODE_ENV production
set_env PORT "$PORT"
set_env HOST "$BIND_HOST"
set_env DATA_DIR "$DATA_DIR"
set_env OCI_HOST "$HOSTNAME_VALUE"
[ -n "$REGION" ] && set_env OCI_REGION "$REGION"

# Secrets : uniquement générés s'ils sont absents ou vides (jamais écrasés).
if [ -z "$(get_env CLOUD_ADMIN_TOKEN)" ]; then
  set_env CLOUD_ADMIN_TOKEN "$(openssl rand -hex 24)"
  log "Jeton administrateur /cloud généré."
fi
if [ -z "$(get_env CLOUD_SECRET)" ]; then
  if [ -f "${DATA_DIR}/cloud/.master.key" ]; then
    log "Clé maître existante détectée : CLOUD_SECRET laissé vide pour conserver les identifiants chiffrés."
  else
    set_env CLOUD_SECRET "$(openssl rand -hex 32)"
    log "Clé de chiffrement CLOUD_SECRET générée (ne la change plus ensuite)."
  fi
fi

# Valeurs par défaut (modifiables dans le fichier d'environnement).
ensure_env() {
  local key="$1" value="$2"
  [ -n "$(get_env "$key")" ] || set_env "$key" "$value"
}
ensure_env CLOUD_MAX_VIDEO_MB 1024
ensure_env CLOUD_MAX_SOUND_MB 25
ensure_env CLOUD_TRANSCODE_THREADS 1
ensure_env CLOUD_TRANSCODE_PRESET veryfast
ensure_env CLOUD_FFMPEG_THREADS 0
ensure_env CLOUD_MAX_RESTARTS 10
chmod 600 "$ENV_FILE"
chown root:root "$ENV_FILE"

# ── 4. Déploiement des fichiers et dépendances ──────────────────────────────
log "Copie de l'application dans ${APP_DIR}…"
if [ "$(realpath "$SRC_DIR")" != "$(realpath "$APP_DIR")" ]; then
  rsync -a --delete \
    --exclude 'node_modules/' \
    --exclude 'data/' \
    --exclude '.git/' \
    --exclude '.vercel/' \
    --exclude '.env' \
    --exclude '.env.*' \
    --exclude '*.log' \
    "${SRC_DIR}/" "${APP_DIR}/"
fi

log "Installation des dépendances de production (npm ci)…"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund >/dev/null
chown -R root:root "$APP_DIR"
chmod -R go-w "$APP_DIR"

# ── 5. Service systemd ──────────────────────────────────────────────────────
log "Installation du service systemd ${SERVICE_NAME}…"
install -d -m 0755 "$SERVICE_DIR"
SERVICE_FILE="${SERVICE_DIR}/${SERVICE_NAME}.service"
sed -e "s|^ExecStart=.*|ExecStart=${NODE_BIN} server.js|" \
    -e "s|^WorkingDirectory=.*|WorkingDirectory=${APP_DIR}|" \
    -e "s|^EnvironmentFile=.*|EnvironmentFile=${ENV_FILE}|" \
    -e "s|^ReadWritePaths=.*|ReadWritePaths=${DATA_DIR}|" \
  "${APP_DIR}/deploy/tiktok-live-cloud.service" > "$SERVICE_FILE"
chmod 644 "$SERVICE_FILE"

systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"

# ── 6. Reverse proxy HTTPS optionnel (Caddy) ────────────────────────────────
if [ -n "$DOMAIN" ]; then
  if ! command -v caddy >/dev/null 2>&1; then
    log "Installation de Caddy (HTTPS automatique via Let's Encrypt)…"
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy >/dev/null
  fi

  install -d -m 0755 "$(dirname "$CADDYFILE")"
  {
    if [ -n "$ACME_EMAIL" ]; then
      printf '{\n\temail %s\n}\n\n' "$ACME_EMAIL"
    fi
    printf '%s {\n' "$DOMAIN"
    printf '\tencode zstd gzip\n'
    printf '\treverse_proxy 127.0.0.1:%s\n' "$PORT"
    printf '\theader {\n\t\t-Server\n\t}\n'
    printf '}\n'
  } > "$CADDYFILE"
  chown root:root "$CADDYFILE"
  chmod 644 "$CADDYFILE"

  caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1 \
    || die "Configuration Caddy invalide (${CADDYFILE})."
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  log "Caddy actif pour https://${DOMAIN} (ports 80 et 443 à ouvrir dans Oracle Cloud)."
fi

# ── 7. Vérification de santé ────────────────────────────────────────────────
log "Vérification du démarrage (/api/cloud/health)…"
HEALTH_OK=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/api/cloud/health" 2>/dev/null | grep -q '"ok":true'; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "$HEALTH_OK" -ne 1 ]; then
  warn "Le service n'a pas répondu avec ffmpeg + ffprobe disponibles."
  systemctl --no-pager -l status "$SERVICE_NAME" || true
  journalctl -u "$SERVICE_NAME" -n 40 --no-pager || true
  die "Installation terminée mais le health check a échoué. Consulte les journaux ci-dessus."
fi

if [ -n "$DOMAIN" ]; then
  PUBLIC_URL="https://${DOMAIN}"
else
  PUBLIC_URL="http://<IP_PUBLIQUE>:${PORT}"
fi

# ── Résumé ──────────────────────────────────────────────────────────────────
cat <<EOF

✅ TikTok Live Cloud est installé, actif et redémarre automatiquement.

   Service systemd : ${SERVICE_NAME}  (systemctl status ${SERVICE_NAME})
   Application     : ${APP_DIR}
   Données         : ${DATA_DIR}
   Configuration   : ${ENV_FILE}  (chmod 600)
   Health check    : http://127.0.0.1:${PORT}/api/cloud/health
   Tableau de bord : ${PUBLIC_URL}/cloud

   Récupérer le jeton admin :
     sudo grep '^CLOUD_ADMIN_TOKEN=' ${ENV_FILE}

   Se connecter : ouvre ${PUBLIC_URL}/cloud?token=<JETON> (puis cookie HttpOnly,
   ou utilise le champ « Jeton administrateur » de la page /cloud).

EOF
if [ -z "$DOMAIN" ]; then
  cat <<EOF
⚠️  Aucun domaine HTTPS fourni : deux options pour accéder au tableau de bord :
   • ouvrir le port ${PORT} dans la Security List Oracle Cloud (HTTPS recommandé), ou
   • tunnel SSH : ssh -i <clé> -L ${PORT}:127.0.0.1:${PORT} ubuntu@<IP>
     puis ouvrir http://localhost:${PORT}/cloud
   Pour activer Caddy + Let's Encrypt, relance :
     sudo DOMAIN=live.example.com ACME_EMAIL=toi@example.com bash deploy/install-oracle.sh

EOF
fi
cat <<EOF
   Commandes utiles :
     sudo systemctl restart ${SERVICE_NAME}
     sudo journalctl -u ${SERVICE_NAME} -f
     sudo bash deploy/install-oracle.sh   # mise à jour sans perdre les données

EOF
