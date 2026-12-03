#!/usr/bin/env bash
# Leadify — concede (ou revoga com --revoke) o papel de platform admin a um usuário que já se
# cadastrou. Platform admin nunca é concedido pela tela (ADR 0006).
#   bash infra/admin-grant.sh voce@suaempresa.com.br [--revoke]
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${LEADIFY_ENV:-/opt/leadify/.env}"
docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE" \
  run --rm --no-deps worker node --import tsx /repo/packages/db/scripts/admin-grant.ts "$@"
