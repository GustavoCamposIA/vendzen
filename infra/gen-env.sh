#!/usr/bin/env bash
# Vendzen (ADR 0025): gera o arquivo de ambiente de produção com segredos novos.
#   infra/gen-env.sh <arquivo> <domínio> <tls: e-mail do Let's Encrypt | internal>
# As variáveis SMTP_* vêm do ambiente (o install.sh pergunta). Nunca sobrescreve um arquivo que
# já existe: trocar DATA_ENCRYPTION_KEY ou JWT_SECRET de uma instalação em uso perde dados/sessões.
set -euo pipefail

out="${1:?uso: gen-env.sh <arquivo> <domínio> <tls>}"
domain="${2:?informe o domínio}"
tls="${3:?informe o e-mail do certificado HTTPS ou internal}"

if [ -e "$out" ]; then
  echo "ERRO: $out já existe. Não vou sobrescrever segredos em uso." >&2
  exit 1
fi

# A senha fica entre aspas simples (o compose não interpreta $ nem # ali); aspa simples não cabe.
[[ "${SMTP_PASS:-}" != *"'"* ]] || { echo "ERRO: a senha do SMTP não pode ter aspa simples (')." >&2; exit 1; }

hex() { openssl rand -hex "$1"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# JWT HS256 assinado com o segredo (chaves "anon" e "service_role" do Supabase, sem expiração curta).
jwt() {
  local role="$1" secret="$2" now exp header payload sig
  now="$(date +%s)"
  exp=$((now + 10 * 365 * 24 * 3600))
  header="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
  payload="$(printf '{"role":"%s","iss":"supabase","iat":%s,"exp":%s}' "$role" "$now" "$exp" | b64url)"
  sig="$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -hmac "$secret" -binary | b64url)"
  printf '%s.%s.%s' "$header" "$payload" "$sig"
}

jwt_secret="$(hex 32)"
umask 077
cat >"$out" <<EOF
# Vendzen — ambiente de produção. Gerado em $(date -u +%Y-%m-%dT%H:%M:%SZ) por infra/gen-env.sh.
# GUARDE UMA CÓPIA FORA DO SERVIDOR (gerenciador de senhas). Sem a DATA_ENCRYPTION_KEY os CPFs e
# as chaves de IA cadastradas ficam ilegíveis para sempre.

VENDZEN_DOMAIN=${domain}
VENDZEN_TLS=${tls}

# Banco e Supabase (Auth/Storage)
POSTGRES_PASSWORD=$(hex 24)
JWT_SECRET=${jwt_secret}
ANON_KEY=$(jwt anon "$jwt_secret")
SERVICE_ROLE_KEY=$(jwt service_role "$jwt_secret")

# App
APP_SECRET=$(hex 32)
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)
WAHA_API_KEY=$(hex 24)

# E-mail (login, convites, recuperação de senha)
SMTP_HOST=${SMTP_HOST:-}
SMTP_PORT=${SMTP_PORT:-587}
SMTP_USER=${SMTP_USER:-}
SMTP_PASS='${SMTP_PASS:-}'
SMTP_FROM=${SMTP_FROM:-Vendzen <nao-responda@${domain}>}
SMTP_ADMIN_EMAIL=${SMTP_ADMIN_EMAIL:-nao-responda@${domain}}

LOG_LEVEL=info
EOF
chmod 600 "$out"
echo "ambiente gravado em $out (permissão 600)"
