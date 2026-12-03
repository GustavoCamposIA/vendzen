#!/usr/bin/env bash
# Leadify — backup (ADR 0025): banco inteiro (pg_dump, inclui Auth e Storage), arquivos do Storage
# e sessões do WhatsApp. O .env NÃO vai junto (guarde-o à parte, no gerenciador de senhas): o backup
# leva só a impressão digital da DATA_ENCRYPTION_KEY para o restore conferir. Guarda 7 diários e 4 semanais em /opt/leadify/backups (só na VPS:
# baixe uma cópia de vez em quando, docs/operacao.md). O cron do install.sh roda às 03:30.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${LEADIFY_ENV:-/opt/leadify/.env}"
DEST="${LEADIFY_BACKUPS:-/opt/leadify/backups}"
COMPOSE=(docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE")
PROJECT="${COMPOSE_PROJECT_NAME:-leadify}"

stamp="$(date +%Y%m%d-%H%M%S)"
umask 077
mkdir -p "$DEST/daily" "$DEST/weekly"
work="$DEST/daily/leadify-$stamp"
mkdir "$work"
trap 'rm -rf "$work"' ERR

echo "[$(date -Is)] backup em $work"
# Banco: formato custom (restaura com pg_restore), como supabase_admin para levar todos os schemas.
"${COMPOSE[@]}" exec -T db pg_dump -U supabase_admin -d postgres -Fc -Z 6 >"$work/postgres.dump"

# Arquivos: Storage (mídia, anexos, conhecimento, exportações) e sessões do WAHA (evita parear de novo).
for vol in storage-data waha-sessions; do
  docker run --rm -v "${PROJECT}_${vol}:/data:ro" -v "$work:/out" alpine:3.22 \
    tar czf "/out/${vol}.tgz" -C /data .
done
# Impressão digital (não a chave): o restore recusa um .env com outra DATA_ENCRYPTION_KEY.
grep -E '^DATA_ENCRYPTION_KEY=' "$ENV_FILE" | cut -d= -f2- | tr -d '\r\n' | sha256sum | cut -d' ' -f1 >"$work/key.sha256"

# Confere o dump antes de considerar o backup bom. Daqui em diante o backup fica, mesmo se a
# rotação falhar (antes, um `ls` sem resultado disparava o trap e apagava o backup do dia).
"${COMPOSE[@]}" exec -T db pg_restore --list >/dev/null <"$work/postgres.dump"
trap - ERR
du -sh "$work" | awk '{print "tamanho: " $1}'

# Domingo também vira semanal.
if [ "$(date +%u)" = "7" ]; then
  cp -al "$work" "$DEST/weekly/leadify-$stamp"
fi

# Rotação: 7 diários e 4 semanais (o nome tem a data, então a ordem alfabética é a cronológica).
prune() {
  find "$1" -mindepth 1 -maxdepth 1 -type d -name 'leadify-*' | sort -r | tail -n +"$(($2 + 1))" | xargs -r rm -rf
}
prune "$DEST/daily" 7
prune "$DEST/weekly" 4
echo "[$(date -Is)] ok"
