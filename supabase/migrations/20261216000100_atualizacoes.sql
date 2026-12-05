-- =============================================================================
-- Vendzen — Fase 9: atualizações pela tela (ADR 0034)
--
-- O vigia (infra/vigia.sh, cron na VPS, FORA dos contêineres) lê os pedidos, roda o
-- infra/update.sh e grava o estado e o andamento aqui. O app só registra pedidos (tipo, sem
-- parâmetro) e mostra o que o vigia gravou: nunca chega ao Docker nem ao git.
-- Dados da plataforma (sem organization_id), como platform_settings: RLS ligada, nenhum grant
-- para authenticated; o app usa withService nas telas de /admin.
-- Compatível com o código anterior: só tabelas novas.
-- =============================================================================

create table public.platform_update_state (
  id boolean primary key default true check (id),
  current_sha text,
  latest_sha text,
  -- O que mudou da versão em uso até a mais nova: [{ "sha", "title", "date" }] (até 50).
  changes jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'),
  changes_total int not null default 0,
  touches_db boolean not null default false,
  images_ready boolean,
  checked_at timestamptz,
  check_error text,
  vigia_seen_at timestamptz,
  vigia_version int,
  updated_at timestamptz not null default now()
);
insert into public.platform_update_state default values;

create table public.platform_update_requests (
  id uuid primary key default app.uuid_v7(),
  kind text not null check (kind in ('verificar', 'atualizar')),
  status text not null default 'pendente'
    check (status in ('pendente', 'rodando', 'ok', 'voltou', 'falhou', 'expirado')),
  -- Etapa da atualização: backup, codigo, imagens, app, pronto.
  step text check (step in ('backup', 'codigo', 'imagens', 'app', 'pronto')),
  requested_by uuid references auth.users (id) on delete set null,
  from_sha text,
  to_sha text,
  log_tail text check (length(log_tail) <= 20000),
  error text check (length(error) <= 2000),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
-- Um pedido aberto por vez (verificar ou atualizar).
create unique index platform_update_requests_one_open on public.platform_update_requests ((true))
  where status in ('pendente', 'rodando');
create index platform_update_requests_created on public.platform_update_requests (created_at desc);

create trigger touch_updated_at before update on public.platform_update_state
  for each row execute function app.touch_updated_at();
-- Auditoria só do pedido (quem clicou); o andamento do vigia muda a linha a cada etapa.
create trigger audit_row after insert on public.platform_update_requests
  for each row execute function app.audit_row();

alter table public.platform_update_state enable row level security;
alter table public.platform_update_requests enable row level security;
grant all on public.platform_update_state, public.platform_update_requests to service_role;
