#!/usr/bin/env bash
# Vendzen — atualização (ADR 0025/0026): backup → código novo → imagens da versão → migrations → app.
# As imagens de cada commit vêm prontas do GHCR (ou são compiladas aqui, se não houver). Se o app
# novo não ficar saudável, volta o código e as imagens anteriores. Migrations já aplicadas ficam:
# por isso toda migration precisa ser compatível com o código anterior (docs/operacao.md).
#   bash infra/update.sh            # atualiza para o último commit do main
#   bash infra/update.sh --check    # só diz se há versão nova (não muda nada)
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

git -C "$APP_DIR" fetch -q origin
before="$(git -C "$APP_DIR" rev-parse HEAD)"
target="$(git -C "$APP_DIR" rev-parse '@{upstream}')"
if [ "${1:-}" = "--check" ]; then
  if [ "$before" = "$target" ]; then echo "Já está na versão mais nova ($before)."; exit 0; fi
  echo "Há versão nova: $before → $target"
  git -C "$APP_DIR" log --oneline "$before..$target"
  exit 0
fi
[ "$before" != "$target" ] || { echo "Já está na versão mais nova ($before)."; exit 0; }

progress backup
say "Backup antes de atualizar"
bash "$APP_DIR/infra/backup.sh"

progress codigo
say "Código novo"
git -C "$APP_DIR" merge -q --ff-only "$target"
echo "$before → $target"
git -C "$APP_DIR" log --oneline "$before..$target"

progress imagens
say "Imagens da versão nova"
export VENDZEN_IMAGE_TAG="sha-$target"
ensure_images

progress app
say "Migrations e app"
"${COMPOSE[@]}" up -d --no-build

if wait_healthy 36; then
  say "Atualizado ($target)"
  # Vigia das atualizações pela tela (ADR 0034): entra na primeira atualização que já o conhece.
  [ -f /etc/cron.d/vendzen-vigia ] || bash "$APP_DIR/infra/vigia.sh" --install || warn "não consegui instalar o vigia das atualizações"
  # Limpa imagens antigas do app (cada versão tem ~2,5 GB); fica a anterior, para voltar.
  docker images --format '{{.Repository}}:{{.Tag}}' |
    grep -E "^$VENDZEN_IMAGES-(web|worker):sha-" |
    grep -v -e ":sha-$target\$" -e ":sha-$before\$" |
    xargs -r docker rmi >/dev/null 2>&1 || true
  exit 0
fi

echo "O app novo não ficou saudável. Voltando para a versão anterior ($before)." >&2
"${COMPOSE[@]}" logs --tail 80 web migrate >&2 || true
git -C "$APP_DIR" reset -q --hard "$before"
export VENDZEN_IMAGE_TAG="sha-$before"
"${COMPOSE[@]}" up -d --no-build web worker
wait_healthy 36 && echo "Voltou para $before. Investigue antes de tentar de novo." >&2
exit 1
