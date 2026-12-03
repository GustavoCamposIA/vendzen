-- Vendzen (ADR 0025): o mesmo que `auto_expose_new_tables = false` faz no Supabase local.
-- Tabela/sequência/função nova no schema public NÃO ganha acesso automático de anon,
-- authenticated nem service_role: cada migration dá os grants explícitos (CLAUDE.md).
-- Idempotente; roda antes de toda leva de migrations.
alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke usage, select on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated, service_role;
