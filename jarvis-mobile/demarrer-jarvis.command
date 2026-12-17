#!/bin/bash
# Démarre Jarvis et ouvre un accès depuis le téléphone. Double-clique ce fichier, rien d'autre à faire.
cd "$(dirname "$0")" || exit 1
set -u

RESET=$'\033[0m'; DIM=$'\033[2m'; BOLD=$'\033[1m'; CY=$'\033[38;5;117m'; AM=$'\033[38;5;215m'
titre() { printf '\n%s%s%s\n' "$BOLD" "$1" "$RESET"; }
info() { printf '%s%s%s\n' "$DIM" "$1" "$RESET"; }
err()  { printf '%s%s%s\n' "$AM" "$1" "$RESET"; }

printf '\033[2J\033[H'
printf '%s        ◯  J A R V I S%s\n' "$CY" "$RESET"
info "Démarrage. Laisse cette fenêtre ouverte tant que tu veux utiliser Jarvis."

# ---------------------------------------------------------------- Node
if ! command -v node >/dev/null 2>&1; then
  err "Node.js n'est pas installé sur ce Mac."
  info "J'ouvre la page officielle : télécharge la version « LTS », installe-la,"
  info "puis double-clique de nouveau sur ce fichier."
  open "https://nodejs.org/fr/download" 2>/dev/null
  read -r -p "Appuie sur Entrée pour fermer. " _; exit 1
fi
MAJEUR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJEUR" -lt 20 ]; then
  err "Node.js $(node -v) est trop ancien, il en faut au moins la version 20."
  open "https://nodejs.org/fr/download" 2>/dev/null
  read -r -p "Appuie sur Entrée pour fermer. " _; exit 1
fi

# ---------------------------------------------------------------- dépendances
if [ ! -d node_modules ]; then
  titre "Installation des composants"
  info "Une minute environ, la première fois seulement."
  npm install --no-audit --no-fund || { err "L'installation a échoué."; read -r -p "Entrée pour fermer. " _; exit 1; }
fi

# ---------------------------------------------------------------- configuration
if [ ! -f .env ]; then
  titre "Première configuration"
  CODE=$(node -e "console.log(require('crypto').randomBytes(5).toString('hex'))")
  CAL=$(node -e "console.log(require('crypto').randomBytes(16).toString('hex'))")
  printf '\n  Ton code d'"'"'accès : %s%s%s\n' "$BOLD$CY" "$CODE" "$RESET"
  info "  Note-le : il te sera demandé une fois sur le téléphone."
  printf '\n'
  read -r -p "  Clé API Anthropic (colle-la, ou laisse vide) : " CLE
  {
    echo "ANTHROPIC_API_KEY=${CLE}"
    echo "JARVIS_MODEL=claude-opus-5-5"
    echo "JARVIS_ACCESS_CODE=${CODE}"
    echo "JARVIS_CALENDAR_KEY=${CAL}"
    echo "JARVIS_TIMEZONE=Europe/Paris"
    echo "PORT=8787"
    echo "SMTP_HOST="
    echo "SMTP_PORT=465"
    echo "SMTP_USER="
    echo "SMTP_PASS="
    echo "MAIL_FROM="
    echo "MAIL_DEFAULT_TO="
  } > .env
  info "  Configuration enregistrée dans le fichier .env."
fi
CODE_ACCES=$(grep '^JARVIS_ACCESS_CODE=' .env | cut -d= -f2-)

# ---------------------------------------------------------------- cloudflared
# Petit programme de Cloudflare qui donne une adresse publique au serveur, sans compte.
TUNNEL=""
if command -v cloudflared >/dev/null 2>&1; then TUNNEL=$(command -v cloudflared)
elif [ -x ./bin/cloudflared ]; then TUNNEL=./bin/cloudflared
else
  titre "Téléchargement de l'outil d'accès à distance"
  info "Programme officiel de Cloudflare, depuis github.com/cloudflare/cloudflared."
  ARCH=$(uname -m); [ "$ARCH" = "x86_64" ] && ARCH="amd64" || ARCH="arm64"
  mkdir -p bin
  if curl -fsSL -o bin/cloudflared.tgz "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${ARCH}.tgz" 2>/dev/null; then
    tar -xzf bin/cloudflared.tgz -C bin 2>/dev/null && chmod +x bin/cloudflared && rm -f bin/cloudflared.tgz && TUNNEL=./bin/cloudflared
  fi
  [ -z "$TUNNEL" ] && err "Téléchargement impossible : Jarvis restera accessible sur ce Mac seulement."
fi

# ---------------------------------------------------------------- démarrage
titre "Démarrage du serveur"
node server/server.js > .jarvis-serveur.log 2>&1 &
PID_SERVEUR=$!
nettoyer() { printf '\n'; info "Arrêt de Jarvis."; kill "$PID_SERVEUR" 2>/dev/null; [ -n "${PID_TUNNEL:-}" ] && kill "$PID_TUNNEL" 2>/dev/null; exit 0; }
trap nettoyer INT TERM

for _ in $(seq 1 40); do
  curl -fsS http://127.0.0.1:8787/api/sante >/dev/null 2>&1 && break
  sleep 0.25
done
if ! curl -fsS http://127.0.0.1:8787/api/sante >/dev/null 2>&1; then
  err "Le serveur n'a pas démarré. Détail :"; tail -5 .jarvis-serveur.log
  read -r -p "Entrée pour fermer. " _; exit 1
fi
CERVEAU=$(node -p "JSON.parse(require('fs').readFileSync('/dev/stdin','utf8')).claude ? 'Claude' : 'mode local'" < <(curl -fsS http://127.0.0.1:8787/api/sante) 2>/dev/null || echo "?")
info "Serveur prêt ($CERVEAU)."

ADRESSE="http://localhost:8787"
if [ -n "$TUNNEL" ]; then
  titre "Ouverture de l'accès depuis le téléphone"
  "$TUNNEL" tunnel --url http://localhost:8787 > .jarvis-tunnel.log 2>&1 &
  PID_TUNNEL=$!
  for _ in $(seq 1 60); do
    PUB=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' .jarvis-tunnel.log 2>/dev/null | head -1)
    [ -n "$PUB" ] && break
    sleep 0.5
  done
  [ -n "${PUB:-}" ] && ADRESSE="$PUB"
fi

printf '\033[2J\033[H'
printf '%s        ◯  J A R V I S%s\n\n' "$CY" "$RESET"
if [ "$ADRESSE" != "http://localhost:8787" ]; then
  printf '  %sScanne ce carré avec l'"'"'appareil photo de ton iPhone%s\n\n' "$BOLD" "$RESET"
  node -e "require('qrcode-terminal').generate(process.argv[1], { small: true }, (q) => console.log(q.split('\n').map(l => '  ' + l).join('\n')))" "$ADRESSE" 2>/dev/null
else
  err "  Pas d'accès à distance : Jarvis ne marche que sur ce Mac."
fi
printf '\n  Adresse  %s%s%s\n' "$BOLD$CY" "$ADRESSE" "$RESET"
printf '  Code     %s%s%s\n\n' "$BOLD" "$CODE_ACCES" "$RESET"
info "  Sur l'iPhone : ouvre l'adresse, entre le code, puis Partager > Sur l'écran d'accueil."
info "  Ferme cette fenêtre ou fais Ctrl-C pour arrêter Jarvis."
printf '\n'
open "$ADRESSE" 2>/dev/null
wait "$PID_SERVEUR"
