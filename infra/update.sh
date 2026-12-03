#!/usr/bin/env bash
# Leadify — atualização (ADR 0025): backup → código novo → imagens → migrations → app.
# Se o app novo não ficar saudável, volta para as imagens anteriores. (Migrations já aplicadas
# ficam: por isso toda migration precisa ser compatível com o código anterior — docs/operacao.md.)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${LEADIFY_ENV:-/opt/leadify/.env}"
COMPOSE=(docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE")

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

wait_healthy() {
  local state=starting
  for _ in $(seq 1 36); do
    state="$(docker inspect -f '{{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -q web)" 2>/dev/null || echo starting)"
    [ "$state" = "healthy" ] && return 0
    sleep 5
  done
  return 1
}

say "Backup antes de atualizar"
bash "$APP_DIR/infra/backup.sh"

say "Código novo"
before="$(git -C "$APP_DIR" rev-parse HEAD)"
git -C "$APP_DIR" pull --ff-only
after="$(git -C "$APP_DIR" rev-parse HEAD)"
echo "$before → $after"

say "Guardando as imagens atuais para voltar se precisar"
for img in leadify-web leadify-worker; do
  docker image inspect "$img:latest" >/dev/null 2>&1 && docker tag "$img:latest" "$img:rollback"
done

say "Imagens novas"
"${COMPOSE[@]}" build web worker

say "Migrations e app"
"${COMPOSE[@]}" up -d

if wait_healthy; then
  say "Atualizado ($after)"
  exit 0
fi

echo "O app novo não ficou saudável. Voltando para as imagens anteriores." >&2
"${COMPOSE[@]}" logs --tail 80 web migrate >&2 || true
for img in leadify-web leadify-worker; do
  docker image inspect "$img:rollback" >/dev/null 2>&1 && docker tag "$img:rollback" "$img:latest"
done
git -C "$APP_DIR" checkout -q "$before"
"${COMPOSE[@]}" up -d --no-build web worker
wait_healthy && echo "Voltou para $before. Investigue antes de tentar de novo." >&2
exit 1
