-- =============================================================================
-- Fase 5a — Captação de leads por webhook/formulário (ADR 0022)
--
-- Cada fonte tem uma URL pública /api/capture/{token}. A rota só valida e grava o
-- corpo cru em event_log (source = 'capture') e o recebimento em webhook_lead_captures;
-- o trigger cria o job `capture.process`, que transforma o payload em contato (sem
-- duplicar) e negócio na etapa da fonte. Token e segredo HMAC nunca são legíveis por
-- authenticated: o servidor grava por asOrg depois de a RLS confirmar o acesso.
-- =============================================================================

create table public.webhook_sources (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null default 'webhook' check (kind in ('formulario', 'webhook')),
  -- sha256 do token da URL. Nulo até o servidor gerar o primeiro (logo após criar).
  token_hash text unique check (token_hash is null or char_length(token_hash) = 64),
  token_last4 text check (token_last4 is null or char_length(token_last4) = 4),
  -- Opcional: exige X-Leadify-Signature (HMAC-SHA256 do corpo) com este segredo.
  hmac_secret_enc text,
  template text not null default 'generico'
    check (template in ('formulario_leadify', 'generico', 'elementor', 'typeform', 'rdstation')),
  -- campo do Leadify → caminho no payload (ex.: {"phone": "lead.telefone"}). Vazio = só heurística.
  mapping jsonb not null default '{}' check (jsonb_typeof(mapping) = 'object'),
  pipeline_id uuid not null,
  stage_id uuid not null,
  lead_mode text not null default 'reaproveitar_aberto' check (lead_mode in ('reaproveitar_aberto', 'sempre_novo')),
  owner_mode text not null default 'nenhum' check (owner_mode in ('nenhum', 'fixo', 'rodizio')),
  owner_user_id uuid references auth.users (id) on delete set null,
  owner_pool uuid[] not null default '{}',
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  legal_basis text not null default 'consentimento' check (legal_basis in ('consentimento', 'legitimo_interesse')),
  consent_text text not null default '' check (char_length(consent_text) <= 1000),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, pipeline_id, stage_id) references public.stages (organization_id, pipeline_id, id),
  check (owner_mode <> 'fixo' or owner_user_id is not null),
  check (owner_mode <> 'rodizio' or cardinality(owner_pool) > 0)
);
create index on public.webhook_sources (organization_id, created_at desc);

-- O corpo cru fica no event_log (retenção de 30 dias para capture); aqui, o que foi extraído.
alter table public.event_log drop constraint event_log_source_check;
alter table public.event_log add constraint event_log_source_check check (source in ('waha', 'capture'));
alter table public.event_log add column webhook_source_id uuid;
alter table public.event_log add constraint event_log_webhook_source_fk
  foreign key (organization_id, webhook_source_id) references public.webhook_sources (organization_id, id) on delete cascade;

create table public.webhook_lead_captures (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  source_id uuid not null,
  event_id uuid not null unique,
  status text not null default 'recebido' check (status in ('recebido', 'processado', 'ignorado', 'erro')),
  reason text check (char_length(reason) <= 300),
  contact_id uuid,
  lead_id uuid,
  contact_created boolean not null default false,
  lead_created boolean not null default false,
  -- Campos extraídos (nome, telefone, e-mail, UTM…): é o que a tela mostra. Retenção de 90 dias.
  fields jsonb not null default '{}',
  is_test boolean not null default false,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, source_id) references public.webhook_sources (organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete set null (contact_id),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete set null (lead_id)
);
create index on public.webhook_lead_captures (organization_id, source_id, received_at desc);
create index on public.webhook_lead_captures (organization_id, received_at desc);

-- -----------------------------------------------------------------------------
-- Regras
-- -----------------------------------------------------------------------------

create trigger touch_updated_at before update on public.webhook_sources
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.webhook_sources
  for each row execute function app.audit_row();

-- Dono fixo / do rodízio precisa ser membro (atendente ou acima).
create or replace function app.webhook_source_owners() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  u uuid;
begin
  foreach u in array (case when new.owner_user_id is null then new.owner_pool else new.owner_pool || new.owner_user_id end) loop
    if not exists (select 1 from public.organization_members m
                    where m.organization_id = new.organization_id and m.user_id = u and m.status = 'active'
                      and m.role in ('agent', 'manager', 'admin')) then
      raise exception 'Responsável não é atendente desta organização' using errcode = 'P0001', hint = 'validation';
    end if;
  end loop;
  return new;
end $$;

create trigger webhook_source_owners before insert or update of owner_user_id, owner_pool on public.webhook_sources
  for each row execute function app.webhook_source_owners();

-- event_log: WAHA → channel.event; captação → capture.process.
create or replace function app.enqueue_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source = 'capture' then
    perform app.enqueue_job(new.organization_id, 'capture.process', jsonb_build_object('event_id', new.id),
                            'capture.process:' || new.id);
  else
    perform app.enqueue_job(new.organization_id, 'channel.event', jsonb_build_object('event_id', new.id),
                            'channel.event:' || new.id);
  end if;
  return null;
end $$;

-- Tempo real: a tela de recebimentos recarrega sozinha.
create trigger signal_capture after insert or update on public.webhook_lead_captures
  for each row execute function app.signal_row('capture');

-- -----------------------------------------------------------------------------
-- RLS + grants (gerente para cima: os recebimentos trazem PII de quem não é da carteira)
-- -----------------------------------------------------------------------------

alter table public.webhook_sources enable row level security;
alter table public.webhook_lead_captures enable row level security;
grant all on public.webhook_sources, public.webhook_lead_captures to service_role;

grant select (id, organization_id, name, kind, token_last4, template, mapping, pipeline_id, stage_id, lead_mode,
              owner_mode, owner_user_id, owner_pool, tags, legal_basis, consent_text, active,
              created_by, created_at, updated_at)
  on public.webhook_sources to authenticated;
grant insert (organization_id, name, kind, template, mapping, pipeline_id, stage_id, lead_mode, owner_mode,
              owner_user_id, owner_pool, tags, legal_basis, consent_text, active, created_by)
  on public.webhook_sources to authenticated;
grant update (name, kind, template, mapping, pipeline_id, stage_id, lead_mode, owner_mode, owner_user_id, owner_pool,
              tags, legal_basis, consent_text, active)
  on public.webhook_sources to authenticated;
grant delete on public.webhook_sources to authenticated;

create policy webhook_sources_select on public.webhook_sources for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy webhook_sources_insert on public.webhook_sources for insert to authenticated
  with check (app.has_role(organization_id, 'manager'));
create policy webhook_sources_update on public.webhook_sources for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy webhook_sources_delete on public.webhook_sources for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

grant select on public.webhook_lead_captures to authenticated;
create policy webhook_lead_captures_select on public.webhook_lead_captures for select to authenticated
  using (app.has_role(organization_id, 'manager'));
