#!/usr/bin/env bash
# Vendzen (ADR 0025): aplica as migrations de supabase/migrations que ainda não rodaram.
# Mesmo controle do Supabase CLI (supabase_migrations.schema_migrations). Cada arquivo roda numa
# transação junto com o registro: falhou, nada fica pela metade. O seed de dev nunca roda aqui.
set -euo pipefail

psql() { command psql -v ON_ERROR_STOP=1 -X -q "$@"; }

for i in $(seq 1 30); do
  if command psql -X -q -c "select 1" >/dev/null 2>&1; then break; fi
  echo "esperando o banco ($i)…"; sleep 2
done

psql -f /infra/db/privileges.sql
psql -c "create schema if not exists supabase_migrations;
         create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);"

applied=0
for f in /migrations/*.sql; do
  base="$(basename "$f" .sql)"
  version="${base%%_*}"
  name="${base#*_}"
  if [ -n "$(psql -tA -c "select 1 from supabase_migrations.schema_migrations where version = '${version}'")" ]; then
    continue
  fi
  echo "aplicando ${base}"
  { cat "$f"; printf '\n;\ninsert into supabase_migrations.schema_migrations (version, name) values (%s, %s);\n' "'${version}'" "'${name}'"; } \
    | psql --single-transaction
  applied=$((applied + 1))
done
echo "migrations em dia (${applied} aplicada(s) agora)"
