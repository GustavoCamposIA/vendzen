#!/usr/bin/env bash
# Leadify — concede (ou revoga com --revoke) o papel de platform admin a um usuário que já se
# cadastrou. Platform admin nunca é concedido pela tela (ADR 0006).
#   bash infra/admin-grant.sh voce@suaempresa.com.br [--revoke]
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
"${COMPOSE[@]}" run --rm --no-deps worker node --import tsx /repo/packages/db/scripts/admin-grant.ts "$@"
