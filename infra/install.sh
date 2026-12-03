#!/usr/bin/env bash
# Leadify — instalação numa VPS Ubuntu 24.04 limpa (ADR 0025). Rode como root:
#   git clone <repositório> /opt/leadify/app && sudo bash /opt/leadify/app/infra/install.sh
# Instala Docker e firewall (22/80/443), pergunta domínio, e-mail do Let's Encrypt e SMTP, gera os
# segredos em /opt/leadify/.env (600), sobe tudo e agenda o backup diário. Pode rodar de novo:
# o .env existente é mantido (nunca troca segredos em uso).
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_DIR="${LEADIFY_BASE:-/opt/leadify}"
ENV_FILE="$BASE_DIR/.env"
COMPOSE=(docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE")

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33mATENÇÃO: %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "rode como root (sudo bash infra/install.sh)."
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || warn "testado no Ubuntu 24.04; este sistema é ${PRETTY_NAME:-desconhecido}."
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ "$mem_mb" -ge 3500 ] || warn "a VPS tem ${mem_mb} MB de RAM; o recomendado é 4 GB ou mais."

say "Pacotes do sistema"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git openssl ufw dnsutils >/dev/null

if ! command -v docker >/dev/null 2>&1; then
  say "Docker (repositório oficial)"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  systemctl enable --now docker
fi

say "Firewall: só SSH (22), HTTP (80) e HTTPS (443)"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null
warn "o Docker publica portas por fora do ufw; por isso só o Caddy (80/443) publica alguma."

mkdir -p "$BASE_DIR/backups"
chmod 700 "$BASE_DIR" "$BASE_DIR/backups"

if [ -f "$ENV_FILE" ]; then
  say "Usando o ambiente que já existe em $ENV_FILE"
else
  say "Configuração"
  read -rp "Domínio do app (ex.: app.suaempresa.com.br): " domain
  [[ "$domain" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "domínio inválido: $domain"
  read -rp "E-mail para o Let's Encrypt (avisos do certificado): " acme
  [[ "$acme" == *@* ]] || die "e-mail inválido."
  echo "SMTP para os e-mails de login, convite e senha (Brevo, SES, Resend…):"
  read -rp "  servidor SMTP: " SMTP_HOST
  read -rp "  porta [587]: " SMTP_PORT; SMTP_PORT="${SMTP_PORT:-587}"
  read -rp "  usuário: " SMTP_USER
  read -rsp "  senha (não aparece): " SMTP_PASS; echo
  read -rp "  remetente [Leadify <nao-responda@${domain#*.}>]: " SMTP_FROM
  SMTP_FROM="${SMTP_FROM:-Leadify <nao-responda@${domain#*.}>}"
  SMTP_ADMIN_EMAIL="$(sed -E 's/.*<([^>]+)>.*/\1/' <<<"$SMTP_FROM")"
  export SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS SMTP_FROM SMTP_ADMIN_EMAIL
  bash "$APP_DIR/infra/gen-env.sh" "$ENV_FILE" "$domain" "$acme"
fi

domain="$(grep -E '^LEADIFY_DOMAIN=' "$ENV_FILE" | cut -d= -f2-)"
public_ip="$(curl -fsS4 https://api.ipify.org || true)"
dns_ip="$(dig +short A "$domain" | tail -n1 || true)"
if [ -n "$public_ip" ] && [ "$dns_ip" != "$public_ip" ]; then
  warn "o DNS de $domain aponta para '${dns_ip:-nada}', mas esta VPS é $public_ip. O HTTPS só sai quando o registro A apontar para cá."
fi

say "Construindo as imagens (alguns minutos na primeira vez)"
"${COMPOSE[@]}" build

say "Subindo"
"${COMPOSE[@]}" up -d

say "Esperando o app responder"
for i in $(seq 1 60); do
  state="$(docker inspect -f '{{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -q web)" 2>/dev/null || echo starting)"
  [ "$state" = "healthy" ] && break
  sleep 5
done
[ "${state:-}" = "healthy" ] || { "${COMPOSE[@]}" ps; die "o app não ficou saudável. Veja: ${COMPOSE[*]} logs web migrate"; }

say "Backup diário às 03:30 (7 diários + 4 semanais em $BASE_DIR/backups)"
cat >/etc/cron.d/leadify-backup <<EOF
30 3 * * * root bash $APP_DIR/infra/backup.sh >>/var/log/leadify-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/leadify-backup

cat <<EOF

$(printf '\033[1;32m')Leadify no ar: https://$domain$(printf '\033[0m')

1. Crie a sua conta em https://$domain/cadastrar e confirme o e-mail.
2. Torne-se administrador da plataforma:
     bash $APP_DIR/infra/admin-grant.sh voce@suaempresa.com.br
3. GUARDE FORA DESTE SERVIDOR uma cópia de $ENV_FILE (gerenciador de senhas).
   Sem a DATA_ENCRYPTION_KEY os CPFs e as chaves de IA ficam ilegíveis; sem a VPS, os backups
   locais somem junto — baixe-os de vez em quando (docs/operacao.md).
4. Atualizar depois: bash $APP_DIR/infra/update.sh
EOF
