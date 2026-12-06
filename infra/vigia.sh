#!/usr/bin/env bash
# Vendzen — vigia das atualizações (Fase 9, ADR 0034). Roda a cada minuto pelo cron, como root,
# FORA dos contêineres. A cada giro:
#   1. dá sinal de vida no banco (hora, versão em uso, versão do vigia);
#   2. expira pedido velho (mais de 15 min na fila) e encerra pedido que ficou "rodando" pela metade;
#   3. pega o pedido da fila (só o tipo: verificar ou atualizar) e faz o trabalho;
#   4. verifica sozinho uma vez por dia (de madrugada, depois do backup das 03:30).
# E cuida dos backups (Fase 9b, ADR 0041), num processo à parte (--backups): mede o disco e a pasta
# de backups e faz os pedidos da tela de apagar ou guardar um backup. O caminho do pedido só vale se
# tiver o formato exato e existir na pasta; o mais novo e o completo mais novo nunca são apagados.
# O app só registra pedidos e mostra o que o vigia grava: ele nunca chega ao Docker nem ao git.
# Nada que vem do banco vira comando: a versão é sempre a do main (como no update.sh) e os
# valores vão ao psql como variáveis (:'nome'), nunca colados no SQL.
#   bash infra/vigia.sh             # um giro (o cron chama assim)
#   bash infra/vigia.sh --install   # instala o cron e a rotação do registro (install.sh e update.sh)
#   bash infra/vigia.sh --status    # mostra o estado e os últimos pedidos
# Trocas para teste (packages/db/test/atualizacoes.test.ts): VIGIA_PSQL, VIGIA_UPDATE_CMD,
# VIGIA_REPO, VIGIA_NO_FETCH=1, VIGIA_TARGET_REF, VIGIA_NO_IMAGES=1, VIGIA_LOCK (none = sem trava), VIGIA_LOG_DIR,
# VIGIA_BACKUPS (pasta dos backups), VIGIA_BACKUP_LOCK (none = sem trava).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

VIGIA_VERSION=2
LOCK="${VIGIA_LOCK:-/run/vendzen-vigia.lock}"
REPO="${VIGIA_REPO:-$APP_DIR}"
LOG_DIR="${VIGIA_LOG_DIR:-/var/log}"
BACKUPS="${VIGIA_BACKUPS:-${VENDZEN_BACKUPS:-$BASE_DIR/backups}}"
# A mesma trava do backup.sh: nada de apagar ou medir no meio de um backup.
BACKUP_LOCK="${VIGIA_BACKUP_LOCK:-/run/vendzen-backups.lock}"
BACKUP_RE='^(daily|weekly|kept)/vendzen-[0-9]{8}-[0-9]{6}$'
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

# ---------------------------------------------------------------------------------------------
# Backups (Fase 9b, ADR 0041). As regras são as mesmas de packages/core/src/backups.ts.
# ---------------------------------------------------------------------------------------------

# Backups na pasta (caminho relativo), do mais novo para o mais velho; no mesmo horário: kept, daily, weekly.
backup_list() {
  local k d
  for k in kept daily weekly; do
    [ -d "$BACKUPS/$k" ] || continue
    for d in "$BACKUPS/$k"/vendzen-*; do
      if [ -d "$d" ] && [ ! -L "$d" ]; then printf '%s %s\n' "${d##*/vendzen-}" "$k/${d##*/}"; fi
    done
  done | LC_ALL=C sort -s -k1,1r | cut -d' ' -f2
}

# Tem tudo que o restore.sh precisa.
backup_complete() { [ -s "$1/postgres.dump" ] && [ -s "$1/storage-data.tgz" ] && [ -s "$1/waha-sessions.tgz" ] && [ -s "$1/key.sha256" ]; }

# Bytes no disco dos arquivos que só esta pasta tem (os de link único: o semanal é cópia do diário).
backup_frees() { find "$1" -type f -links 1 -printf '%b\n' | awk '{s += $1} END {printf "%d", s * 512}'; }

# Motivo para não apagar (vazio = pode): o mais novo e o completo mais novo ficam sempre.
backup_protected() {
  local first="" complete="" p
  while IFS= read -r p; do
    [ -n "$first" ] || first="$p"
    if [ -z "$complete" ] && backup_complete "$BACKUPS/$p"; then complete="$p"; fi
  done < <(backup_list)
  if [ "$1" = "$first" ]; then
    echo "O backup mais novo fica sempre."
  elif [ "$1" = "$complete" ]; then
    echo "É o backup completo mais novo: ele fica sempre."
  fi
}

# Um pedido da tela. O caminho vem do banco: só vale com o formato exato e existindo na pasta.
backup_request() {
  local id="$1" kind="$2" path="$3" dir why="" freed="" err="" st
  dir="$BACKUPS/$path"
  if ! [[ "$path" =~ $BACKUP_RE ]]; then
    why="Backup inválido."
  elif [ ! -d "$dir" ] || [ -L "$dir" ]; then
    why="Este backup não existe mais na VPS."
  elif [ "$kind" = "apagar" ]; then
    why="$(backup_protected "$path")"
    if [ -z "$why" ]; then
      freed="$(backup_frees "$dir")"
      if ! err="$(rm -rf -- "$dir" 2>&1)"; then why="Não consegui apagar: ${err:0:300}"; freed=""; fi
    fi
  elif [ "$kind" = "guardar" ]; then
    if [[ "$path" == kept/* ]]; then
      why="Já está guardado."
    elif ! backup_complete "$dir"; then
      why="Backup incompleto: não vale guardar."
    elif [ -e "$BACKUPS/kept/${path#*/}" ]; then
      why="Este backup já está guardado."
    elif ! err="$(mkdir -p "$BACKUPS/kept" 2>&1 && mv -- "$dir" "$BACKUPS/kept/${path#*/}" 2>&1)"; then
      why="Não consegui guardar: ${err:0:300}"
    fi
  else
    why="Pedido desconhecido."
  fi
  if [ -z "$why" ]; then st=ok; else st=falhou; fi
  q -v id="$id" -v st="$st" -v err="$why" -v freed="$freed" <<'SQL'
update public.platform_backup_requests
   set status = :'st', error = nullif(:'err', ''), freed_bytes = nullif(:'freed', '')::bigint, finished_at = now()
 where id = :'id'::uuid;
SQL
  log "backup: $kind $path → $st${why:+ ($why)}"
}

# Disco a cada giro; a lista só quando a pasta mudou (nomes, tamanhos e links dos arquivos) ou se pedirem.
backup_scan() {
  local force="$1" target="$BACKUPS" total="" used="" free="" sig stored rows="" p d s size frees complete taken bytes
  [ -d "$target" ] || target="$(dirname "$target")"
  read -r total used free < <(df -B1 --output=size,used,avail "$target" 2>/dev/null | tail -n 1) || true
  q -v total="$total" -v used="$used" -v free="$free" <<'SQL'
update public.platform_backup_state
   set disk_total_bytes = nullif(:'total', '')::bigint, disk_used_bytes = nullif(:'used', '')::bigint,
       disk_free_bytes = nullif(:'free', '')::bigint, disk_checked_at = now();
SQL
  sig="$(if [ -d "$BACKUPS" ]; then find "$BACKUPS" -mindepth 2 -maxdepth 3 -printf '%P %s %n\n'; fi | LC_ALL=C sort | md5sum | cut -d' ' -f1)"
  stored="$(q <<<"select coalesce(signature, '') from public.platform_backup_state where scanned_at is not null;")"
  if [ "$force" != "1" ] && [ "$sig" = "$stored" ]; then return 0; fi
  while IFS= read -r p; do
    d="$BACKUPS/$p"
    s="${p##*/vendzen-}"
    size="$(du -s -B1 "$d" | cut -f1)"
    frees="$(backup_frees "$d")"
    if backup_complete "$d"; then complete=true; else complete=false; fi
    taken="$(date -d "${s:0:8} ${s:9:2}:${s:11:2}:${s:13:2}" -Iseconds 2>/dev/null || true)"
    rows+="$p"$'\x1f'"$size"$'\x1f'"$frees"$'\x1f'"$complete"$'\x1f'"$taken"$'\x1e'
  done < <(backup_list)
  bytes=0
  if [ -d "$BACKUPS" ]; then bytes="$(du -s -B1 "$BACKUPS" | cut -f1)"; fi
  q -v sig="$sig" -v rows="$rows" -v bytes="$bytes" <<'SQL'
update public.platform_backup_state
   set backups_bytes = :'bytes'::bigint, signature = :'sig', scanned_at = now(), scan_error = null,
       backups = (select coalesce(jsonb_agg(jsonb_build_object(
                           'path', split_part(e, chr(31), 1),
                           'size_bytes', nullif(split_part(e, chr(31), 2), '')::bigint,
                           'frees_bytes', nullif(split_part(e, chr(31), 3), '')::bigint,
                           'complete', split_part(e, chr(31), 4) = 'true',
                           'taken_at', nullif(split_part(e, chr(31), 5), '')) order by n), '[]'::jsonb)
                    from unnest(string_to_array(:'rows', chr(30))) with ordinality as t(e, n)
                   where e <> '');
SQL
}

backups_work() {
  if [ "$BACKUP_LOCK" != "none" ]; then
    exec 8>>"$BACKUP_LOCK"
    flock -n 8 || exit 0 # backup.sh rodando: fica para o próximo giro
  fi
  # Com a trava na mão, "rodando" ficou pela metade; pedido velho não age depois de surpresa.
  q <<'SQL'
update public.platform_backup_requests
   set status = 'falhou', finished_at = now(),
       error = 'Interrompido no meio (o vigia parou). Confira a lista antes de pedir de novo.'
 where status = 'rodando';
update public.platform_backup_requests set status = 'expirado', finished_at = now()
 where status = 'pendente' and created_at < now() - interval '15 minutes';
SQL
  local job id rest kind path changed=0
  while true; do
    job="$(q <<'SQL'
update public.platform_backup_requests set status = 'rodando', started_at = now()
 where id = (select id from public.platform_backup_requests where status = 'pendente' order by created_at, id limit 1)
returning id || '|' || kind || '|' || backup;
SQL
)"
    [ -n "$job" ] || break
    id="${job%%|*}"
    rest="${job#*|}"
    kind="${rest%%|*}"
    path="${rest#*|}"
    [[ "$id" =~ ^[0-9a-f-]{36}$ ]] || die "pedido de backup com id inesperado"
    backup_request "$id" "$kind" "$path"
    changed=1
  done
  backup_scan "$changed"
}

case "${1:-}" in
  --install) install_cron; exit 0 ;;
  # Interno: o giro chama num processo à parte (um erro aqui não segura as atualizações).
  --backups) backups_work; exit 0 ;;
  --status)
    q <<'SQL'
select 'em uso: ' || coalesce(left(current_sha, 7), '?') || ' · mais nova: ' || coalesce(left(latest_sha, 7), '?')
       || ' · verificado: ' || coalesce(checked_at::text, 'nunca') || ' · vigia: ' || coalesce(vigia_seen_at::text, 'nunca')
  from public.platform_update_state;
select created_at::timestamp(0) || '  ' || kind || '  ' || status || coalesce('  ' || error, '')
  from public.platform_update_requests order by created_at desc limit 10;
select 'backups: ' || jsonb_array_length(backups) || ' · ' || coalesce(pg_size_pretty(backups_bytes), '?')
       || ' · disco livre: ' || coalesce(pg_size_pretty(disk_free_bytes), '?') || ' · medido: ' || coalesce(scanned_at::text, 'nunca')
  from public.platform_backup_state;
select created_at::timestamp(0) || '  ' || kind || ' ' || backup || '  ' || status || coalesce('  ' || error, '')
  from public.platform_backup_requests order by created_at desc limit 10;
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

# Backups: pedidos da tela e a medida do disco, num processo à parte (pasta estranha ou tabela
# ainda sem migration não seguram as atualizações).
"$BASH" "${BASH_SOURCE[0]}" --backups || log "backups: o giro falhou (veja acima)"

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
