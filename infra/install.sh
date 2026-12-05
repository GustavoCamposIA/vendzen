#!/usr/bin/env bash
# Vendzen — instalação numa VPS Ubuntu limpa (ADR 0025/0026). Rode como root, de dentro do clone:
#   bash infra/install.sh                      # pergunta o que precisa
#   bash infra/install.sh --check [--domain D] # só confere a máquina (não muda nada)
#   bash infra/install.sh --domain app.empresa.com.br --acme-email voce@empresa.com.br \
#        --smtp-host smtp.brevo.com --smtp-port 587 --smtp-user login --smtp-from 'Vendzen <nao-responda@empresa.com.br>'
# Sem perguntas, a senha do SMTP nunca vai por parâmetro: o script grava o resto, para com o código 3
# e pede `bash infra/set-env.sh --secret SMTP_PASS` numa outra janela; depois, rode de novo.
# Pode rodar quantas vezes precisar: o .env existente é mantido (segredos nunca são trocados).
#
# Saída para quem acompanha (o Claude da instalação guiada lê isto): linhas "==> [n/8] etapa",
# "OK|AVISO|FALHA: …" no --check. Códigos: 0 ok · 1 erro · 2 a máquina não passou no --check ·
# 3 falta a senha do SMTP · 4 o app não ficou saudável.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

check_only=0 open_signup=0 domain="" acme="" smtp_host="" smtp_port="" smtp_user="" smtp_from=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check_only=1 ;;
    --domain) domain="${2:?}"; shift ;;
    --acme-email) acme="${2:?}"; shift ;;
    --smtp-host) smtp_host="${2:?}"; shift ;;
    --smtp-port) smtp_port="${2:?}"; shift ;;
    --smtp-user) smtp_user="${2:?}"; shift ;;
    --smtp-from) smtp_from="${2:?}"; shift ;;
    --open-signup) open_signup=1 ;;
    --build) export VENDZEN_BUILD=1 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) die "opção desconhecida: $1 (veja --help)" ;;
  esac
  shift
done

TOTAL=8
step() { say "[$1/$TOTAL] $2"; }
[ -f "$ENV_FILE" ] && [ -z "$domain" ] && domain="$(grep -E '^VENDZEN_DOMAIN=' "$ENV_FILE" | cut -d= -f2- || true)"

# ---------------------------------------------------------------------------------------------
# Conferência da máquina. Não muda nada; é o --check e a etapa 1.
# ---------------------------------------------------------------------------------------------
failures=0
ok() { printf 'OK: %s\n' "$*"; }
aviso() { printf 'AVISO: %s\n' "$*"; }
falha() { printf 'FALHA: %s\n' "$*"; failures=$((failures + 1)); }

public_ip() { curl -fsS4 --max-time 10 https://api.ipify.org 2>/dev/null || true; }
dns_ip() { { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}'; } || true; }

check_machine() {
  if [ "$(id -u)" -eq 0 ]; then ok "rodando como root"; else falha "rode como root (sudo -i e depois o comando de novo)"; fi

  . /etc/os-release
  case "${ID:-}-${VERSION_ID:-}" in
    ubuntu-24.04|ubuntu-22.04) ok "sistema ${PRETTY_NAME}" ;;
    ubuntu-*) aviso "testado no Ubuntu 24.04; este é ${PRETTY_NAME}" ;;
    *) falha "sistema ${PRETTY_NAME:-desconhecido}: o instalador é para Ubuntu (24.04 recomendado)" ;;
  esac

  case "$(uname -m)" in
    x86_64) ok "processador x86_64" ;;
    aarch64) aviso "processador ARM: não há imagem pronta, o app será compilado aqui (10–20 min)" ;;
    *) falha "processador $(uname -m) não suportado" ;;
  esac

  local mem swap disk
  mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  swap=$(awk '/SwapTotal/ {print int($2/1024)}' /proc/meminfo)
  if [ "$mem" -ge 3500 ]; then ok "memória ${mem} MB (+ ${swap} MB de swap)"
  elif [ "$mem" -ge 1800 ]; then aviso "memória ${mem} MB: funciona com swap (o instalador cria 4 GB), mas 4 GB de RAM é o recomendado"
  else falha "memória ${mem} MB: o mínimo é 2 GB (recomendado 4 GB)"; fi

  disk=$(df -Pm / | awk 'NR==2 {print int($4/1024)}')
  if [ "$disk" -ge 20 ]; then ok "disco livre ${disk} GB"
  elif [ "$disk" -ge 12 ]; then aviso "disco livre ${disk} GB: cabe, mas sobra pouco para mídia e backups"
  else falha "disco livre ${disk} GB: precisa de pelo menos 12 GB"; fi

  local port users
  for port in 80 443; do
    users="$({ ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 | sort -u | tr '\n' ' '; } || true)"
    if [ -z "$users" ]; then ok "porta $port livre"
    elif [[ "$users" == *docker-proxy* ]] && [ -n "$("${COMPOSE[@]}" ps -q caddy 2>/dev/null)" ]; then ok "porta $port já é do Vendzen"
    else falha "porta $port ocupada por: ${users}(pare/remova esse serviço; ex.: systemctl disable --now apache2 nginx)"; fi
  done

  if curl -sS -o /dev/null --max-time 10 https://ghcr.io/v2/ && curl -sS -o /dev/null --max-time 10 https://download.docker.com/; then
    ok "acesso à internet (GitHub e Docker)"
  else
    falha "sem acesso a ghcr.io ou download.docker.com (firewall do provedor?)"
  fi

  local ip
  ip="$(public_ip)"
  if [ -n "$ip" ]; then ok "IP público desta VPS: $ip"; else aviso "não consegui descobrir o IP público"; fi
  if [ -n "$domain" ]; then
    local resolved
    resolved="$(dns_ip "$domain")"
    if [ -z "$resolved" ]; then falha "o domínio $domain ainda não aponta para lugar nenhum (crie o registro A para $ip)"
    elif [ -n "$ip" ] && [ "$resolved" != "$ip" ]; then falha "o domínio $domain aponta para $resolved, mas esta VPS é $ip (corrija o registro A)"
    else ok "o domínio $domain aponta para esta VPS"; fi
  fi
}

if [ "$check_only" = 1 ]; then
  check_machine
  [ "$failures" -eq 0 ] && { echo "Tudo certo para instalar."; exit 0; }
  echo "$failures problema(s) para resolver antes de instalar."
  exit 2
fi

step 1 "Conferindo a máquina"
check_machine
[ "$failures" -eq 0 ] || die "a máquina não passou na conferência (acima). Resolva e rode de novo." 2

step 2 "Pacotes do sistema e Docker"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git openssl ufw dnsutils >/dev/null
if ! command -v docker >/dev/null 2>&1; then
  . /etc/os-release
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  systemctl enable --now docker
fi
docker compose version

step 3 "Memória (swap) e firewall"
mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem" -lt 7000 ] && [ "$(awk '/SwapTotal/ {print $2}' /proc/meminfo)" -eq 0 ]; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo "swap de 4 GB criada (a VPS tem ${mem} MB de RAM)"
fi
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for rule in 22/tcp 80/tcp 443/tcp 443/udp; do ufw allow "$rule" >/dev/null; done
ufw --force enable >/dev/null
echo "firewall: só SSH (22), HTTP (80) e HTTPS (443). O Docker publica por fora do ufw; por isso só o Caddy publica portas."

step 4 "Configuração (segredos em $ENV_FILE)"
mkdir -p "$BASE_DIR/backups"
chmod 700 "$BASE_DIR" "$BASE_DIR/backups"
if [ -f "$ENV_FILE" ] && grep -q '^VENDZEN_DOMAIN=' "$ENV_FILE"; then
  echo "usando o ambiente que já existe (os segredos nunca são trocados)"
else
  # Sem --domain e com terminal: pergunta como antes. Sem terminal: precisa dos parâmetros.
  if [ -z "$domain" ]; then
    [ -t 0 ] || die "sem terminal para perguntar: passe --domain, --acme-email e --smtp-* (veja --help)."
    read -rp "Domínio do app (ex.: app.suaempresa.com.br): " domain
  fi
  [[ "$domain" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "domínio inválido: $domain"
  if [ -z "$acme" ] && [ -t 0 ]; then read -rp "E-mail para avisos do certificado HTTPS: " acme; fi
  [[ "$acme" == *@*.* ]] || die "e-mail do certificado inválido: ${acme:-vazio} (--acme-email)"
  if [ -z "$smtp_host" ] && [ -t 0 ]; then
    echo "SMTP para os e-mails de login, convite e senha (Brevo, Resend, Amazon SES…):"
    read -rp "  servidor SMTP: " smtp_host
    read -rp "  porta [587]: " smtp_port
    read -rp "  usuário: " smtp_user
    read -rp "  remetente [Vendzen <nao-responda@${domain#*.}>]: " smtp_from
    read -rsp "  senha (não aparece): " SMTP_PASS; echo
    export SMTP_PASS
  fi
  [ -n "$smtp_host" ] || die "informe o servidor SMTP (--smtp-host)."
  export SMTP_HOST="$smtp_host" SMTP_PORT="${smtp_port:-587}" SMTP_USER="$smtp_user"
  export SMTP_FROM="${smtp_from:-Vendzen <nao-responda@${domain#*.}>}"
  SMTP_ADMIN_EMAIL="$(sed -E 's/.*<([^>]+)>.*/\1/' <<<"$SMTP_FROM")"
  export SMTP_ADMIN_EMAIL
  bash "$APP_DIR/infra/gen-env.sh" "$ENV_FILE" "$domain" "$acme"
fi
if ! bash "$APP_DIR/infra/set-env.sh" --check SMTP_PASS >/dev/null; then
  echo "Falta a senha do SMTP. Numa outra janela do terminal (fora do Claude), rode:"
  echo "  bash $APP_DIR/infra/set-env.sh --secret SMTP_PASS"
  echo "e depois rode este instalador de novo."
  exit 3
fi
domain="$(grep -E '^VENDZEN_DOMAIN=' "$ENV_FILE" | cut -d= -f2-)"

step 5 "DNS"
ip="$(public_ip)"
resolved="$(dns_ip "$domain")"
if [ -n "$ip" ] && [ "$resolved" != "$ip" ]; then
  warn "o domínio $domain aponta para '${resolved:-nada}', mas esta VPS é $ip. O site só abre com HTTPS quando o registro A apontar para cá (o Caddy tenta de novo sozinho)."
else
  echo "$domain → ${resolved:-?}"
fi

step 6 "Imagens do app ($VENDZEN_IMAGE_TAG)"
ensure_images

step 7 "Subindo e esperando o app responder"
"${COMPOSE[@]}" up -d --no-build
if ! wait_healthy 72; then
  "${COMPOSE[@]}" ps
  "${COMPOSE[@]}" logs --tail 60 migrate web >&2 || true
  die "o app não ficou saudável em 6 minutos (logs acima)." 4
fi

step 8 "Cadastro e backup diário"
# Instalação nova (nenhuma empresa ainda): cadastro só por convite e só a 1ª conta cria empresa
# (ADR 0026). Marca para não mexer de novo: depois quem decide é o admin, em /admin/configuracoes.
marker="$BASE_DIR/.cadastro-configurado"
if [ ! -f "$marker" ]; then
  orgs="$("${COMPOSE[@]}" exec -T db psql -U postgres -d postgres -tAX -c 'select count(*) from public.organizations')"
  if [ "$orgs" = "0" ] && [ "$open_signup" = 0 ]; then
    "${COMPOSE[@]}" exec -T db psql -U postgres -d postgres -qX -c \
      'update public.platform_settings set signup_enabled = false, org_creation_open = false'
    echo "cadastro fechado: a primeira conta cria a empresa; as demais entram por convite"
  else
    echo "cadastro aberto (mude em /admin/configuracoes)"
  fi
  touch "$marker"
fi
cat >/etc/cron.d/vendzen-backup <<EOF
30 3 * * * root bash $APP_DIR/infra/backup.sh >>/var/log/vendzen-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/vendzen-backup
echo "backup diário às 03:30 (7 diários + 4 semanais em $BASE_DIR/backups)"
# Atualizações pela tela (Admin → Atualizações, ADR 0034): o vigia roda fora dos contêineres.
bash "$APP_DIR/infra/vigia.sh" --install

cat <<EOF

$(printf '\033[1;32m')Vendzen no ar: https://$domain$(printf '\033[0m')

1. Crie a sua conta em https://$domain/cadastrar e confirme o e-mail. A primeira conta cria a empresa.
2. Torne-se administrador da plataforma:
     bash $APP_DIR/infra/admin-grant.sh voce@suaempresa.com.br
3. GUARDE FORA DESTE SERVIDOR uma cópia de $ENV_FILE (gerenciador de senhas).
   Sem a DATA_ENCRYPTION_KEY os CPFs e as chaves de IA ficam ilegíveis; sem a VPS, os backups
   locais somem junto. Baixe-os de vez em quando (docs/operacao.md).
4. Atualizar depois: bash $APP_DIR/infra/update.sh
EOF
