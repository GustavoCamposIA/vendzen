#!/usr/bin/env bash
# Vendzen — vigia das atualizações (Fase 9, ADR 0034). Roda a cada minuto pelo cron, como root,
# FORA dos contêineres. A cada giro:
#   1. dá sinal de vida no banco (hora, versão em uso, versão do vigia);
#   2. expira pedido velho (mais de 15 min na fila) e encerra pedido que ficou "rodando" pela metade;
#   3. pega o pedido da fila (só o tipo: verificar ou atualizar) e faz o trabalho;
#   4. verifica sozinho uma vez por dia (de madrugada, depois do backup das 03:30).
# O app só registra pedidos e mostra o que o vigia grava: ele nunca chega ao Docker nem ao git.
# Nada que vem do banco vira comando: a versão é sempre a do main (como no update.sh) e os
# valores vão ao psql como variáveis (:'nome'), nunca colados no SQL.
#   bash infra/vigia.sh             # um giro (o cron chama assim)
#   bash infra/vigia.sh --install   # instala o cron e a rotação do registro (install.sh e update.sh)
#   bash infra/vigia.sh --status    # mostra o estado e os últimos pedidos
# Trocas para teste (packages/db/test/atualizacoes.test.ts): VIGIA_PSQL, VIGIA_UPDATE_CMD,
# VIGIA_REPO, VIGIA_NO_FETCH=1, VIGIA_TARGET_REF, VIGIA_NO_IMAGES=1, VIGIA_LOCK (none = sem trava), VIGIA_LOG_DIR.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

VIGIA_VERSION=1
LOCK="${VIGIA_LOCK:-/run/vendzen-vigia.lock}"
REPO="${VIGIA_REPO:-$APP_DIR}"
LOG_DIR="${VIGIA_LOG_DIR:-/var/log}"
TARGET_REF="${VIGIA_TARGET_REF:-}"
[ -n "$TARGET_REF" ] || TARGET_REF='@{upstream}'
if [ -n "${VIGIA_UPDATE_CMD:-}" ]; then
  read -ra UPDATE_CMD <<<"$VIGIA_UPDATE_CMD"
else
  UPDATE_CMD=(bash "$APP_DIR/infra/update.sh")
fi

install_cron() {
  cat >/etc/cron.d/vendzen-vigia <<EOF
# Vendzen: vigia das atualizações (ADR 0034). Um giro por minuto; sai na hora se não houver pedido.
* * * * * root bash $APP_DIR/infra/vigia.sh >>$LOG_DIR/vendzen-vigia.log 2>&1
EOF
  chmod 644 /etc/cron.d/vendzen-vigia
  cat >/etc/logrotate.d/vendzen <<EOF
$LOG_DIR/vendzen-*.log {
  weekly
  rotate 4
  compress
  missingok
  notifempty
  copytruncate
}
EOF
  echo "vigia das atualizações instalado (cron a cada minuto)"
}

if [ -n "${VIGIA_PSQL:-}" ]; then
  # shellcheck disable=SC2206 # comando de teste, separado por espaços de propósito
  PSQL=($VIGIA_PSQL)
else
  PSQL=("${COMPOSE[@]}" exec -T db psql -U supabase_admin -d postgres)
fi
# SQL fixo pela entrada padrão; valores só como variáveis do psql (-v nome=valor → :'nome').
q() { "${PSQL[@]}" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
log() { printf '[%s] %s\n' "$(date -Is)" "$*"; }

case "${1:-}" in
  --install) install_cron; exit 0 ;;
  --status)
    q <<'SQL'
select 'em uso: ' || coalesce(left(current_sha, 7), '?') || ' · mais nova: ' || coalesce(left(latest_sha, 7), '?')
       || ' · verificado: ' || coalesce(checked_at::text, 'nunca') || ' · vigia: ' || coalesce(vigia_seen_at::text, 'nunca')
  from public.platform_update_state;
select created_at::timestamp(0) || '  ' || kind || '  ' || status || coalesce('  ' || error, '')
  from public.platform_update_requests order by created_at desc limit 10;
SQL
    exit 0 ;;
  "") ;;
  *) die "uso: bash infra/vigia.sh [--install|--status]" ;;
esac

# Um giro por vez; uma atualização longa segura os giros seguintes.
if [ "$LOCK" != "none" ]; then
  exec 9>"$LOCK"
  flock -n 9 || exit 0
fi

# Banco fora do ar (VPS ligando, atualização trocando o banco): tenta no próximo minuto.
q <<<'select 1' >/dev/null 2>&1 || exit 0

current="$(git -C "$REPO" rev-parse HEAD)"

q -v cur="$current" -v ver="$VIGIA_VERSION" <<'SQL'
update public.platform_update_state set vigia_seen_at = now(), vigia_version = :'ver'::int, current_sha = :'cur';
-- Com a trava na mão, nenhum outro giro está rodando: "rodando" aqui ficou pela metade.
update public.platform_update_requests
   set status = 'falhou', finished_at = now(),
       error = 'Interrompida no meio (a VPS reiniciou ou o vigia parou). Confira a versão em uso antes de tentar de novo.'
 where status = 'rodando';
update public.platform_update_requests set status = 'expirado', finished_at = now()
 where status = 'pendente' and created_at < now() - interval '15 minutes';
SQL

# Verificar: versão mais nova do main, o que mudou, se mexe no banco e se as imagens estão prontas.
check() {
  local err="" target total touches=false images="" changes=""
  if [ "${VIGIA_NO_FETCH:-}" != "1" ] && ! err="$(git -C "$REPO" fetch -q origin 2>&1)"; then
    q -v err="${err:0:500}" <<'SQL'
update public.platform_update_state set checked_at = now(), check_error = 'Não consegui falar com o GitHub: ' || :'err';
SQL
    return 1
  fi
  current="$(git -C "$REPO" rev-parse HEAD)"
  target="$(git -C "$REPO" rev-parse "$TARGET_REF")"
  total=0
  if [ "$target" != "$current" ]; then
    total="$(git -C "$REPO" rev-list --count "$current..$target")"
    # sha␟data␟título␞ (separadores que não aparecem em título de commit).
    changes="$(git -C "$REPO" log -n 50 --format='%H%x1f%cI%x1f%s%x1e' "$current..$target")"
    if [ -n "$(git -C "$REPO" diff --name-only "$current..$target" -- supabase/migrations)" ]; then touches=true; fi
    if [ "${VIGIA_NO_IMAGES:-}" = "1" ]; then
      images=""
    elif timeout 60 docker manifest inspect "$VENDZEN_IMAGES-web:sha-$target" >/dev/null 2>&1 &&
      timeout 60 docker manifest inspect "$VENDZEN_IMAGES-worker:sha-$target" >/dev/null 2>&1; then
      images=true
    else
      images=false
    fi
  fi
  q -v cur="$current" -v latest="$target" -v total="$total" -v touches="$touches" -v images="$images" -v changes="$changes" <<'SQL'
update public.platform_update_state
   set current_sha = :'cur', latest_sha = :'latest', changes_total = :'total'::int, touches_db = :'touches'::boolean,
       images_ready = nullif(:'images', '')::boolean, checked_at = now(), check_error = null,
       changes = (select coalesce(jsonb_agg(jsonb_build_object(
                           'sha', split_part(e, chr(31), 1),
                           'date', nullif(split_part(e, chr(31), 2), ''),
                           'title', left(split_part(e, chr(31), 3), 300)) order by n), '[]'::jsonb)
                    from unnest(string_to_array(:'changes', chr(30))) with ordinality as t(raw, n),
                         lateral (select btrim(raw, E'\n') as e) x
                   where e <> '');
SQL
}

# Grava a etapa da atualização (o banco pode piscar no meio: não derruba a atualização).
set_step() { q -v id="$1" -v step="$2" <<<"update public.platform_update_requests set step = :'step' where id = :'id'::uuid;" >/dev/null 2>&1 || true; }
# Sinal de vida durante uma atualização longa (compilar leva até 20 min).
beat() { q <<<"update public.platform_update_state set vigia_seen_at = now();" >/dev/null 2>&1 || true; }

update() {
  local id="$1" before after rc stamp logf result err tail
  before="$(git -C "$REPO" rev-parse HEAD)"
  stamp="$(date +%Y%m%d-%H%M%S)"
  # O fim do id (aleatório) separa dois pedidos no mesmo segundo: o registro é só deste pedido.
  logf="$LOG_DIR/vendzen-update-$stamp-${id##*-}.log"
  q -v id="$id" -v cur="$before" <<<"update public.platform_update_requests set from_sha = :'cur' where id = :'id'::uuid;"
  log "atualizando (pedido $id); registro em $logf"

  local last_beat=0
  set +e
  # O update.sh marca cada etapa com "::vendzen-etapa <nome>" (VENDZEN_PROGRESS=1).
  VENDZEN_PROGRESS=1 "${UPDATE_CMD[@]}" 2>&1 |
    while IFS= read -r line; do
      printf '%s\n' "$line" >>"$logf"
      case "$line" in
        "::vendzen-etapa "*) set_step "$id" "${line#::vendzen-etapa }" ;;
      esac
      if ((SECONDS - last_beat >= 30)); then
        beat
        last_beat=$SECONDS
      fi
    done
  rc="${PIPESTATUS[0]}"
  set -e

  after="$(git -C "$REPO" rev-parse HEAD)"
  if [ "$rc" = "0" ]; then
    result=ok; err=""
  elif grep -q "Voltando para a versão anterior" "$logf" 2>/dev/null; then
    result=voltou; err="A versão nova não subiu; o sistema voltou para a anterior sozinho."
  else
    result=falhou
    err="$(sed 's/\x1b\[[0-9;]*m//g' "$logf" 2>/dev/null | grep -E 'ERRO|não ficou saudável' | tail -n 1 || true)"
    err="${err:-O update.sh terminou com erro (código $rc).}"
  fi
  tail="$(sed 's/\x1b\[[0-9;]*m//g' "$logf" 2>/dev/null | grep -v '^::vendzen-etapa ' | tail -n 150 | tail -c 19000 || true)"

  # Depois do reinício o banco pode demorar uns segundos: tenta por até 1 minuto.
  for _ in $(seq 1 30); do
    if q -v id="$id" -v st="$result" -v after="$after" -v err="${err:0:1900}" -v tail="$tail" <<'SQL' >/dev/null 2>&1; then break; fi
update public.platform_update_requests
   set status = :'st', to_sha = :'after', error = nullif(:'err', ''), log_tail = :'tail', finished_at = now(),
       step = case when :'st' = 'ok' then 'pronto' else step end
 where id = :'id'::uuid;
update public.platform_update_state set current_sha = :'after', vigia_seen_at = now();
SQL
    sleep 2
  done
  log "atualização: $result ($before → $after)"
  check || true
}

job="$(q <<'SQL'
update public.platform_update_requests set status = 'rodando', started_at = now()
 where id = (select id from public.platform_update_requests where status = 'pendente' order by created_at limit 1)
returning id || '|' || kind;
SQL
)"

if [ -n "$job" ]; then
  id="${job%%|*}"
  kind="${job#*|}"
  [[ "$id" =~ ^[0-9a-f-]{36}$ ]] || die "pedido com id inesperado"
  case "$kind" in
    verificar)
      log "verificando (pedido $id)"
      if check; then st=ok; else st=falhou; fi
      q -v id="$id" -v st="$st" <<'SQL'
update public.platform_update_requests
   set status = :'st', finished_at = now(),
       from_sha = (select current_sha from public.platform_update_state),
       to_sha = (select latest_sha from public.platform_update_state),
       error = (select check_error from public.platform_update_state)
 where id = :'id'::uuid;
SQL
      ;;
    atualizar) update "$id" ;;
  esac
  exit 0
fi

# Verificação automática: uma vez por dia, às 4h da VPS (ou já, se nunca verificou).
due="$(q -v hour="$(date +%H)" <<'SQL'
select checked_at is null or (checked_at < now() - interval '20 hours' and :'hour'::int = 4)
  from public.platform_update_state;
SQL
)"
if [ "$due" = "t" ]; then
  check || log "verificação automática falhou"
fi
