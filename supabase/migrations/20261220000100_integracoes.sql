-- =============================================================================
-- Vendzen — Fase 8c: credencial do Google pela tela (ADR 0039)
--
-- O app OAuth do Google é da instalação. Até aqui só entrava pelo .env da VPS; agora o platform
-- admin cola o ID e o segredo em Admin → Integrações. O .env continua valendo como reserva.
-- Dado da plataforma (sem organization_id), como platform_settings: RLS ligada, nenhum grant
-- para authenticated; web e worker leem por withService. O segredo vai cifrado
-- (integrationSecretKeys) e o audit_redact o esconde.
-- Compatível com o código anterior: só tabela nova.
-- =============================================================================

create table public.platform_integrations (
  id uuid primary key default app.uuid_v7(),
  provider text not null unique check (provider in ('google')),
  client_id text not null check (char_length(client_id) between 10 and 300),
  client_secret_enc text not null,
  secret_last4 text not null default '' check (char_length(secret_last4) <= 4),
  configured_by uuid references auth.users (id) on delete set null,
  -- Última vez que o Google reconheceu a credencial (null = não deu para testar ao salvar).
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger touch_updated_at before update on public.platform_integrations
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.platform_integrations
  for each row execute function app.audit_row();

alter table public.platform_integrations enable row level security;
grant all on public.platform_integrations to service_role;
