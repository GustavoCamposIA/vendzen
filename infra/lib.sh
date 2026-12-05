# shellcheck shell=bash
# Vendzen — o que os scripts de operação têm em comum (ADR 0025/0026). Use com:
#   . "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
#
# Imagens: cada commit do main tem as suas no GHCR (`<repo>-web:sha-<commit>` e `-worker`), publicadas
# pelo CI. A versão em uso é a do commit do código (`git rev-parse HEAD`), então código, migrations e
# imagens andam sempre juntos. Sem imagem publicada (fork, CI ainda rodando) o script compila aqui.

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_DIR="${VENDZEN_BASE:-/opt/vendzen}"
ENV_FILE="${VENDZEN_ENV:-$BASE_DIR/.env}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-vendzen}"
# shellcheck disable=SC2034 # usado por backup.sh e restore.sh (nome dos volumes)
PROJECT="$COMPOSE_PROJECT_NAME"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
# Etapa para o vigia das atualizações (ADR 0034): só aparece com VENDZEN_PROGRESS=1.
progress() { if [ "${VENDZEN_PROGRESS:-}" = "1" ]; then printf '::vendzen-etapa %s\n' "$1"; fi; }
warn() { printf '\033[1;33mATENÇÃO: %s\033[0m\n' "$*" >&2; }
die() { printf '\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit "${2:-1}"; }

# ghcr.io/<dono>/<repositório>, a partir do remoto do git (um fork usa as imagens dele).
default_images() {
  local url
  url="$(git -C "$APP_DIR" remote get-url origin 2>/dev/null || true)"
  if [[ "$url" =~ github\.com[:/]([^/]+)/([^/.]+)(\.git)?$ ]]; then
    printf 'ghcr.io/%s/%s' "${BASH_REMATCH[1],,}" "${BASH_REMATCH[2],,}"
  else
    printf 'vendzen'
  fi
}

commit_tag() {
  local sha
  sha="$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || true)"
  if [ -n "$sha" ]; then printf 'sha-%s' "$sha"; else printf 'latest'; fi
}

export VENDZEN_IMAGES="${VENDZEN_IMAGES:-$(default_images)}"
export VENDZEN_IMAGE_TAG="${VENDZEN_IMAGE_TAG:-$(commit_tag)}"

COMPOSE=(docker compose -f "$APP_DIR/infra/docker-compose.prod.yml" --env-file "$ENV_FILE")
# Override local (smoke test com `tls internal`); em produção não existe.
[ -n "${VENDZEN_COMPOSE_OVERRIDE:-}" ] && COMPOSE+=(-f "$VENDZEN_COMPOSE_OVERRIDE")

# Baixa as imagens da versão; se não houver (ou com VENDZEN_BUILD=1), compila aqui.
ensure_images() {
  # docker pull direto: o `compose pull` de um serviço que também tem `build` pode só avisar e sair 0.
  if [ "${VENDZEN_BUILD:-}" != "1" ] &&
    docker pull -q "$VENDZEN_IMAGES-web:$VENDZEN_IMAGE_TAG" >/dev/null &&
    docker pull -q "$VENDZEN_IMAGES-worker:$VENDZEN_IMAGE_TAG" >/dev/null; then
    echo "imagens $VENDZEN_IMAGES-{web,worker}:$VENDZEN_IMAGE_TAG baixadas"
    return 0
  fi
  [ "${VENDZEN_BUILD:-}" = "1" ] || warn "não achei as imagens prontas desta versão ($VENDZEN_IMAGE_TAG). Compilando aqui (10–20 min)."
  "${COMPOSE[@]}" build web worker
}

# Espera o app responder (healthcheck do contêiner web). $1 = tentativas de 5 s.
wait_healthy() {
  local state=starting
  for _ in $(seq 1 "${1:-60}"); do
    state="$(docker inspect -f '{{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -q web)" 2>/dev/null || echo starting)"
    [ "$state" = "healthy" ] && return 0
    sleep 5
  done
  return 1
}
