#!/usr/bin/env bash
# Vendzen — primeiro comando numa VPS Ubuntu limpa (ADR 0026). Baixa o Vendzen e instala o Claude
# Code, que guia o resto da instalação conversando com você:
#   curl -fsSL https://raw.githubusercontent.com/GustavoCamposIA/vendzen/main/infra/bootstrap.sh | sudo bash
# Não instala o Vendzen em si. No fim, mostra os dois comandos para abrir o Claude.
# Variáveis opcionais: VENDZEN_REPO (fork), VENDZEN_BRANCH, VENDZEN_BASE (padrão /opt/vendzen).
set -euo pipefail

REPO="${VENDZEN_REPO:-https://github.com/GustavoCamposIA/vendzen.git}"
BRANCH="${VENDZEN_BRANCH:-main}"
BASE="${VENDZEN_BASE:-/opt/vendzen}"
APP="$BASE/app"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "rode como root: curl -fsSL … | sudo bash"
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "o Vendzen instala em Ubuntu (24.04 recomendado). Este sistema é ${PRETTY_NAME:-desconhecido}."

say "Pacotes básicos"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git >/dev/null

say "Código do Vendzen em $APP"
mkdir -p "$BASE"
chmod 700 "$BASE"
if [ -d "$APP/.git" ]; then
  git -C "$APP" pull -q --ff-only || echo "(não deu para atualizar o código; seguindo com o que já está aí)"
else
  git clone -q --branch "$BRANCH" "$REPO" "$APP"
fi
git -C "$APP" log -1 --format='versão %h de %cd' --date=short

# O Claude Code pede 4 GB de RAM; com menos, uma swap evita que ele (ou a instalação) caia.
mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem" -lt 7000 ] && [ "$(awk '/SwapTotal/ {print $2}' /proc/meminfo)" -eq 0 ]; then
  say "Swap de 4 GB (a VPS tem ${mem} MB de RAM)"
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

say "Claude Code (instalador oficial da Anthropic)"
if ! command -v claude >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/claude" ]; then
  curl -fsSL https://claude.ai/install.sh | bash
fi
# shellcheck disable=SC2016 # o $HOME/$PATH devem ficar literais no .bashrc
grep -qs '.local/bin' "$HOME/.bashrc" || echo 'export PATH="$HOME/.local/bin:$PATH"' >>"$HOME/.bashrc"

# Instalar mexe no Docker, no firewall e em /opt: o Claude roda como root (o mesmo deste script).
become=""
[ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ] && become="    sudo -i
"

cat <<EOF

$(printf '\033[1;32m')Pronto para instalar.$(printf '\033[0m')

Agora rode estes comandos:

${become}    cd $APP
    ~/.local/bin/claude

Na primeira vez o Claude pede login: ele mostra um link. Abra o link no navegador do seu computador
e, se aparecer um código, cole-o aqui. É preciso uma conta paga do Claude (Pro ou superior) ou uma
chave da Anthropic Console; o plano grátis não inclui o Claude Code.

Depois escreva para ele:  quero instalar o Vendzen

Você vai precisar de: um domínio (ou subdomínio) que você controla e um serviço de e-mail SMTP
(Brevo, Resend, Amazon SES…). O Claude explica cada passo.
EOF
