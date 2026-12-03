#!/usr/bin/env bash
# Leadify — restaura um backup do infra/backup.sh (ADR 0025, docs/operacao.md).
#   bash infra/restore.sh /opt/leadify/backups/daily/leadify-20261203-033000
# APAGA o banco, os arquivos e as sessões atuais e põe os do backup no lugar (antes faz um backup do
# estado atual). O .env em uso precisa ter a mesma DATA_ENCRYPTION_KEY da época do backup (senão os
# CPFs e as chaves somem): o script confere.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${LEADIFY_ENV:-/opt/leadify/.env}"
COMPOSE=(docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE")
PROJECT="${COMPOSE_PROJECT_NAME:-leadify}"
src="${1:?uso: restore.sh <pasta do backup>}"

for f in postgres.dump storage-data.tgz waha-sessions.tgz key.sha256; do
  [ -f "$src/$f" ] || { echo "faltando $src/$f" >&2; exit 1; }
done
current="$(grep -E '^DATA_ENCRYPTION_KEY=' "$ENV_FILE" | cut -d= -f2- | tr -d '\r\n' | sha256sum | cut -d' ' -f1)"
if [ "$current" != "$(cat "$src/key.sha256")" ]; then
  echo "A DATA_ENCRYPTION_KEY de $ENV_FILE não é a da época do backup. Ponha no lugar o .env guardado" >&2
  echo "no gerenciador de senhas (docs/operacao.md, seção 6) e rode de novo." >&2
  exit 1
fi

if [ "${LEADIFY_RESTORE_YES:-}" != "1" ]; then
  read -rp "Isto substitui TODOS os dados atuais pelos de $src. Digite RESTAURAR para seguir: " ok
  [ "$ok" = "RESTAURAR" ] || { echo "cancelado"; exit 1; }
fi

# Antes de apagar qualquer coisa: o dump abre? E guarda o estado atual (dá para voltar atrás).
"${COMPOSE[@]}" exec -T db pg_restore --list >/dev/null <"$src/postgres.dump"

# Apagamentos LGPD já concluídos no banco atual: se o backup for de antes deles, o dado do titular
# voltaria. Anota agora para reaplicar depois (infra/db/reapply-erasures.sql).
erased="$("${COMPOSE[@]}" exec -T db psql -U supabase_admin -d postgres -tA -X -c \
  "copy (select organization_id, contact_id, id, completed_at from public.lgpd_requests
          where kind = 'apagar' and status = 'concluida') to stdout with (format csv)" 2>/dev/null)" || {
  echo "ATENÇÃO: não consegui ler os apagamentos LGPD do banco atual. Depois de restaurar, confira em" >&2
  echo "Configurações → LGPD se algum apagamento feito depois do backup precisa ser refeito." >&2
  erased=""
}
if [ "${LEADIFY_RESTORE_SKIP_SAFETY_BACKUP:-}" != "1" ]; then
  echo "backup do estado atual (por segurança)"
  bash "$APP_DIR/infra/backup.sh"
fi

echo "parando tudo"
"${COMPOSE[@]}" stop

# Banco do zero: o pg_restore --clean não consegue largar as partições do audit_log num banco
# em uso. Volume novo = a imagem cria de novo os papéis e schemas do Supabase.
echo "banco: recriando o volume"
"${COMPOSE[@]}" rm -f -s db
docker volume rm "${PROJECT}_db-data" >/dev/null
"${COMPOSE[@]}" up -d --wait db
# Sem isto as tabelas recriadas herdariam os grants largos da imagem (infra/db/reset-default-acl.sql).
"${COMPOSE[@]}" exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -X \
  <"$APP_DIR/infra/db/reset-default-acl.sql"
echo "banco: restaurando"
"${COMPOSE[@]}" exec -T db pg_restore -U supabase_admin -d postgres --clean --if-exists --single-transaction \
  --exit-on-error <"$src/postgres.dump"

if [ -n "$erased" ]; then
  echo "LGPD: reaplicando apagamentos feitos depois do backup"
  {
    echo "create temp table erased (org uuid, contact uuid, req uuid, done_at timestamptz);"
    echo "copy erased from stdin with (format csv);"
    printf '%s\n' "$erased"
    printf '\\.\n'
    cat "$APP_DIR/infra/db/reapply-erasures.sql"
  } | "${COMPOSE[@]}" exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -X
fi

echo "arquivos"
for vol in storage-data waha-sessions; do
  docker run --rm -v "${PROJECT}_${vol}:/data" -v "$src:/in:ro" alpine:3.22 \
    sh -c "find /data -mindepth 1 -delete && tar xzf /in/${vol}.tgz -C /data"
done

echo "subindo"
"${COMPOSE[@]}" up -d
echo "restaurado de $src"
[ -z "$erased" ] || echo "Os apagamentos LGPD reaplicados rodam no worker em instantes (Configurações → LGPD)."
