#!/usr/bin/env bash
# Vendzen — muda uma configuração do /opt/vendzen/.env sem abrir o arquivo (ADR 0026).
#   bash infra/set-env.sh --secret SMTP_PASS        # pergunta sem mostrar (rode FORA do Claude)
#   bash infra/set-env.sh --check SMTP_PASS         # diz se está preenchido, sem mostrar
#   bash infra/set-env.sh SMTP_HOST smtp.brevo.com  # valores que não são segredo
#   bash infra/set-env.sh --show SMTP_HOST          # mostra (só os que não são segredo)
#   Google Agenda (Fase 8a): GOOGLE_CLIENT_ID por valor, GOOGLE_CLIENT_SECRET por --secret.
# Se o Vendzen estiver no ar, reinicia o que usa a variável para ela valer.
# Os segredos gerados na instalação (chaves, senhas do banco) NÃO mudam por aqui: trocar a
# DATA_ENCRYPTION_KEY perde os dados cifrados (docs/operacao.md, "Trocar segredos").
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PLAIN="VENDZEN_DOMAIN VENDZEN_TLS SMTP_HOST SMTP_PORT SMTP_USER SMTP_FROM SMTP_ADMIN_EMAIL LOG_LEVEL WORKER_CONCURRENCY GOOGLE_CLIENT_ID"
SECRET="SMTP_PASS GOOGLE_CLIENT_SECRET"
is_in() { [[ " $2 " == *" $1 "* ]]; }

[ -f "$ENV_FILE" ] || die "não existe $ENV_FILE ainda: rode o infra/install.sh primeiro."
current() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n1; }

mode="set"
case "${1:-}" in
  --secret|--check|--show) mode="${1#--}"; shift ;;
  ""|-h|--help) sed -n '2,10p' "$0"; exit 0 ;;
esac
name="${1:?informe o nome da variável}"
is_in "$name" "$PLAIN $SECRET" || die "$name não muda por aqui (permitidas: $PLAIN $SECRET)."

case "$mode" in
  check)
    v="$(current "$name")"
    if [ -n "$v" ] && [ "$v" != "''" ]; then echo "$name: preenchido"; exit 0; fi
    echo "$name: vazio"; exit 1 ;;
  show)
    is_in "$name" "$SECRET" && die "$name é segredo: use --check."
    current "$name"; exit 0 ;;
  secret)
    is_in "$name" "$SECRET" || die "$name não é segredo: use set-env.sh $name <valor>."
    [ -t 0 ] || die "rode num terminal seu (fora do Claude), para digitar sem aparecer."
    read -rsp "$name (não aparece): " value; echo
    read -rsp "repita: " again; echo
    [ "$value" = "$again" ] || die "os dois valores não batem."
    [ -n "$value" ] || die "vazio."
    # Entre aspas simples o compose não interpreta $ nem #; aspa simples não cabe ali.
    [[ "$value" != *"'"* ]] || die "a senha não pode ter aspa simples ('). Gere outra no provedor."
    value="'$value'" ;;
  set)
    is_in "$name" "$SECRET" && die "$name é segredo: use --secret (nunca passe senha por parâmetro)."
    value="${2?informe o valor}"
    [[ "$value" != *$'\n'* ]] || die "valor com quebra de linha." ;;
esac

umask 077
tmp="$(mktemp "$ENV_FILE.XXXXXX")"
NAME="$name" VALUE="$value" awk '
  BEGIN { n = ENVIRON["NAME"]; v = ENVIRON["VALUE"]; done = 0 }
  index($0, n "=") == 1 { print n "=" v; done = 1; next }
  { print }
  END { if (!done) print n "=" v }
' "$ENV_FILE" >"$tmp"
chmod 600 "$tmp"
mv "$tmp" "$ENV_FILE"
echo "$name gravado em $ENV_FILE"

# No ar? Recria o que lê o .env para valer o valor novo (domínio também muda o Caddy).
if [ -n "$("${COMPOSE[@]}" ps -q web 2>/dev/null)" ]; then
  "${COMPOSE[@]}" up -d --no-build >/dev/null 2>&1 && echo "Serviços recriados com o valor novo."
fi
