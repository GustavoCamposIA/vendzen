-- =============================================================================
-- Vendzen — Fase 9b: backups pela tela (ADR 0041)
--
-- O vigia (infra/vigia.sh, cron na VPS, como root, FORA dos contêineres) mede o disco e a pasta
-- de backups e grava aqui; o app mostra e registra pedidos de "apagar" ou "guardar" um backup.
-- O pedido leva o caminho do backup (daily|weekly|kept/vendzen-AAAAMMDD-HHMMSS): o check daqui e o
-- vigia conferem o formato, e o vigia só age num backup que existe de verdade na pasta.
-- Dados da plataforma (sem organization_id): RLS ligada, nenhum grant para authenticated; o app usa
-- withService nas telas de /admin (como platform_update_*).
-- Compatível com o código anterior: só tabelas novas.
-- =============================================================================

create table public.platform_backup_state (
  id boolean primary key default true check (id),
  -- Disco onde ficam os backups (df), em bytes.
  disk_total_bytes bigint,
  disk_used_bytes bigint,
  disk_free_bytes bigint,
  -- Espaço real da pasta de backups (cópias que dividem arquivos contam uma vez só).
  backups_bytes bigint,
  -- [{ "path", "size_bytes", "frees_bytes", "complete" }], do mais novo para o mais velho.
  backups jsonb not null default '[]' check (jsonb_typeof(backups) = 'array'),
  -- Impressão da pasta (nomes e tamanhos dos arquivos): mudou = o vigia mede de novo.
  signature text,
  scanned_at timestamptz,
  disk_checked_at timestamptz,
  scan_error text check (length(scan_error) <= 2000),
  updated_at timestamptz not null default now()
);
insert into public.platform_backup_state default values;

create table public.platform_backup_requests (
  id uuid primary key default app.uuid_v7(),
  kind text not null check (kind in ('apagar', 'guardar')),
  backup text not null check (backup ~ '^(daily|weekly|kept)/vendzen-[0-9]{8}-[0-9]{6}$'),
  status text not null default 'pendente' check (status in ('pendente', 'rodando', 'ok', 'falhou', 'expirado')),
  requested_by uuid references auth.users (id) on delete set null,
  -- Espaço liberado (apagar), medido pelo vigia na hora.
  freed_bytes bigint,
  error text check (length(error) <= 2000),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
-- Um pedido aberto por backup.
create unique index platform_backup_requests_one_open on public.platform_backup_requests (backup)
  where status in ('pendente', 'rodando');
create index platform_backup_requests_created on public.platform_backup_requests (created_at desc);

create trigger touch_updated_at before update on public.platform_backup_state
  for each row execute function app.touch_updated_at();
-- Auditoria do pedido (quem pediu para apagar ou guardar qual backup).
create trigger audit_row after insert on public.platform_backup_requests
  for each row execute function app.audit_row();

alter table public.platform_backup_state enable row level security;
alter table public.platform_backup_requests enable row level security;
grant all on public.platform_backup_state, public.platform_backup_requests to service_role;
