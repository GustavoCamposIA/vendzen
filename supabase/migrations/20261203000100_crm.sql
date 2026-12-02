-- =============================================================================
-- Leadify · Fase 2 · CRM: contatos, empresas, funis, leads (kanban), tarefas,
-- importação e a fila de jobs (antecipada da Fase 3 — ADR 0008).
-- Visibilidade por carteira: ADR 0009. PII cifrada: ADR 0010.
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;

-- -----------------------------------------------------------------------------
-- Utilidades
-- -----------------------------------------------------------------------------

-- Normalização para busca (sem acento, minúsculas). IMMUTABLE para poder indexar.
create or replace function app.search_norm(t text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(t, '')))
$$;
grant execute on function app.search_norm(text) to authenticated, service_role;

-- Bloqueia UPDATE/DELETE em tabelas append-only de timeline. A exclusão em cascata
-- do registro-pai (lead apagado) é permitida.
create or replace function app.timeline_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.leads where id = old.lead_id) then
    return old;
  end if;
  raise exception '% é append-only', tg_table_name using errcode = 'P0001', hint = 'append_only';
end $$;

-- O responsável (coluna em TG_ARGV[0]) precisa ser membro ativo da mesma organização
-- e não pode ser leitor (viewer só consulta; não tem carteira nem tarefas).
create or replace function app.assert_owner_is_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
begin
  if owner is not null and not exists (
    select 1 from public.organization_members m
     where m.organization_id = new.organization_id and m.user_id = owner
       and m.status = 'active' and m.role <> 'viewer'
  ) then
    raise exception 'O responsável precisa ser membro ativo da organização (leitores não recebem carteira).'
      using errcode = 'P0001', hint = 'owner_not_member';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Visibilidade da carteira (ADR 0009)
-- viewer, manager e admin veem tudo; agent vê o que é seu ou está sem dono,
-- a menos que a organização libere tudo (organizations.agents_see_all).
-- Usa o papel REAL do membro: o teto de um API token não amplia visibilidade.
-- -----------------------------------------------------------------------------

alter table public.organizations add column agents_see_all boolean not null default false;
grant update (agents_see_all) on public.organizations to authenticated;

create or replace function app.crm_full_org_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.organization_id), '{}')
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.user_id = auth.uid()
    and m.status = 'active'
    and (app.jwt_claim('lfy_org') is null or m.organization_id::text = app.jwt_claim('lfy_org'))
    and (m.role <> 'agent' or o.agents_see_all)
$$;
grant execute on function app.crm_full_org_ids() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Tipos
-- -----------------------------------------------------------------------------

create type public.lead_status as enum ('open', 'won', 'lost');
create type public.task_status as enum ('open', 'done', 'canceled');
create type public.task_priority as enum ('low', 'normal', 'high', 'urgent');
create type public.import_status as enum ('mapping', 'queued', 'running', 'done', 'failed', 'canceled');
create type public.job_status as enum ('pending', 'running', 'done', 'dead');

-- -----------------------------------------------------------------------------
-- Catálogos da organização
-- -----------------------------------------------------------------------------

create table public.tags (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name extensions.citext not null check (char_length(name) between 1 and 40),
  color text not null default 'gray' check (color ~ '^[a-z]+$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);

create table public.custom_field_defs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  entity text not null check (entity in ('contact', 'lead', 'company')),
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (char_length(label) between 1 and 60),
  type text not null check (type in ('text', 'number', 'date', 'boolean', 'select', 'multiselect', 'url')),
  options jsonb not null default '[]',
  required boolean not null default false,
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, entity, key)
);

-- -----------------------------------------------------------------------------
-- Contatos e empresas
-- -----------------------------------------------------------------------------

create table public.contacts (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email extensions.citext check (email is null or char_length(email) <= 254),
  cpf_enc text,
  cpf_hash text,
  birth_date date,
  address jsonb not null default '{}',
  tags text[] not null default '{}',
  custom_fields jsonb not null default '{}',
  source text not null default 'manual',
  source_meta jsonb not null default '{}',
  consent jsonb not null default '{}',
  blocked_at timestamptz,
  blocked_reason text,
  anonymized_at timestamptz,
  merged_into uuid,
  force_human boolean not null default false,
  ai_authorized_at timestamptz,
  owner_user_id uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, merged_into) references public.contacts (organization_id, id),
  check (merged_into is null or merged_into <> id)
);
-- Um contato "vivo" por telefone/CPF por organização (mesclados e anonimizados não contam).
create unique index contacts_phone_unique on public.contacts (organization_id, phone_e164)
  where phone_e164 is not null and merged_into is null and anonymized_at is null;
create unique index contacts_cpf_unique on public.contacts (organization_id, cpf_hash)
  where cpf_hash is not null and merged_into is null and anonymized_at is null;
create index contacts_email_idx on public.contacts (organization_id, email) where email is not null;
create index contacts_owner_idx on public.contacts (organization_id, owner_user_id);
create index contacts_tags_idx on public.contacts using gin (tags);
create index contacts_name_trgm on public.contacts using gin (app.search_norm(name) extensions.gin_trgm_ops);
create index contacts_list_idx on public.contacts (organization_id, created_at desc, id desc) where merged_into is null;

create table public.contact_phones (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id uuid not null,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  label text not null default '',
  created_at timestamptz not null default now(),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  unique (contact_id, phone_e164)
);
create index on public.contact_phones (organization_id, phone_e164);

create table public.companies (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  legal_name text,
  cnpj text check (cnpj ~ '^[0-9]{14}$'),
  email extensions.citext,
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  website text,
  address jsonb not null default '{}',
  cnae text,
  size text,
  registration_status text,
  enrichment jsonb not null default '{}',
  enriched_at timestamptz,
  enrichment_error text,
  tags text[] not null default '{}',
  custom_fields jsonb not null default '{}',
  owner_user_id uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
-- CNPJ é dado público de empresa (não é PII): guardado em claro, único por organização.
create unique index companies_cnpj_unique on public.companies (organization_id, cnpj) where cnpj is not null;
create index companies_name_trgm on public.companies using gin (app.search_norm(name) extensions.gin_trgm_ops);

create table public.company_people (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  company_id uuid not null,
  contact_id uuid not null,
  role_title text not null default '',
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (organization_id, company_id) references public.companies (organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  unique (company_id, contact_id)
);
create index on public.company_people (organization_id, contact_id);

-- -----------------------------------------------------------------------------
-- Funis, etapas, motivos de perda, planos de tarefa por etapa
-- -----------------------------------------------------------------------------

create table public.pipelines (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  slug extensions.citext not null check (slug ~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'),
  is_default boolean not null default false,
  position int not null default 0,
  archived_at timestamptz,
  -- Rótulos por nicho: lead_singular/lead_plural/won/lost (ex.: Paciente/Pacientes/Agendado/Desistiu).
  vocabulary jsonb not null default '{}',
  settings jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, slug)
);
create unique index pipelines_one_default on public.pipelines (organization_id) where is_default;

create table public.stages (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  pipeline_id uuid not null,
  name text not null check (char_length(name) between 1 and 60),
  position int not null default 0,
  color text not null default 'gray' check (color ~ '^[a-z]+$'),
  is_won boolean not null default false,
  is_lost boolean not null default false,
  win_probability int not null default 0 check (win_probability between 0 and 100),
  expected_days int check (expected_days is null or expected_days > 0),
  requires_human boolean not null default false,
  agent_stage_hint text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, pipeline_id) references public.pipelines (organization_id, id) on delete cascade,
  unique (organization_id, pipeline_id, id),
  unique (organization_id, id),
  check (not (is_won and is_lost))
);
create index on public.stages (pipeline_id, position);

create table public.loss_reasons (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  pipeline_id uuid,               -- null = vale para todos os funis
  name text not null check (char_length(name) between 1 and 80),
  position int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, pipeline_id) references public.pipelines (organization_id, id) on delete cascade,
  unique (organization_id, id)
);

create table public.stage_task_plans (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  stage_id uuid not null,
  title text not null check (char_length(title) between 1 and 160),
  description text not null default '',
  due_in_days int not null default 0 check (due_in_days between 0 and 365),
  priority public.task_priority not null default 'normal',
  position int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, stage_id) references public.stages (organization_id, id) on delete cascade,
  unique (organization_id, id)
);

-- -----------------------------------------------------------------------------
-- Leads
-- -----------------------------------------------------------------------------

create table public.leads (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  pipeline_id uuid not null,
  stage_id uuid not null,
  contact_id uuid not null,
  company_id uuid,
  title text not null check (char_length(title) between 1 and 160),
  status public.lead_status not null default 'open',
  -- Fractional index (ADR plano §5.4). Collation "C": a ordem é byte a byte, como a biblioteca espera.
  rank text collate "C" not null,
  value_cents bigint not null default 0 check (value_cents >= 0),
  currency char(3) not null default 'BRL',
  recurring_cents bigint check (recurring_cents is null or recurring_cents >= 0),
  recurring_interval text check (recurring_interval in ('month', 'year')),
  owner_user_id uuid references auth.users (id) on delete set null,
  expected_close_at date,
  won_at timestamptz,
  lost_at timestamptz,
  lost_reason_id uuid,
  lost_reason_note text,
  source text not null default 'manual',
  source_meta jsonb not null default '{}',
  tags text[] not null default '{}',
  custom_fields jsonb not null default '{}',
  stage_changed_at timestamptz not null default now(),
  last_change_actor_kind public.actor_kind,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, pipeline_id, stage_id) references public.stages (organization_id, pipeline_id, id),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id),
  foreign key (organization_id, company_id) references public.companies (organization_id, id) on delete set null (company_id),
  foreign key (organization_id, lost_reason_id) references public.loss_reasons (organization_id, id) on delete set null (lost_reason_id),
  check ((recurring_cents is null) = (recurring_interval is null))
);
create index leads_board_idx on public.leads (organization_id, stage_id, rank);
create index leads_contact_idx on public.leads (organization_id, contact_id);
create index leads_owner_idx on public.leads (organization_id, owner_user_id) where status = 'open';
create index leads_title_trgm on public.leads using gin (app.search_norm(title) extensions.gin_trgm_ops);

create table public.lead_activities (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id uuid not null,
  kind text not null,
  actor_kind public.actor_kind not null,
  actor_id uuid,
  payload jsonb not null default '{}',
  occurred_at timestamptz not null default now(),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade
);
create index on public.lead_activities (lead_id, occurred_at desc);

create table public.lead_notes (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id uuid not null,
  body text not null check (char_length(body) between 1 and 10000),
  author_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade
);
create index on public.lead_notes (lead_id, created_at desc);

create table public.lead_attachments (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id uuid not null,
  storage_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade
);
create index on public.lead_attachments (lead_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Tarefas
-- -----------------------------------------------------------------------------

create table public.tasks (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  description text not null default '',
  due_at timestamptz,
  priority public.task_priority not null default 'normal',
  status public.task_status not null default 'open',
  completed_at timestamptz,
  completed_by uuid references auth.users (id) on delete set null,
  lead_id uuid,
  contact_id uuid,
  assignee_user_id uuid references auth.users (id) on delete set null,
  -- RFC 5545 (ex.: FREQ=WEEKLY;BYDAY=MO). Ao concluir, a próxima ocorrência é criada.
  recurrence text check (recurrence is null or recurrence ~ '^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$'),
  series_id uuid,
  stage_task_plan_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  foreign key (organization_id, stage_task_plan_id) references public.stage_task_plans (organization_id, id) on delete set null (stage_task_plan_id),
  check ((status = 'done') = (completed_at is not null))
);
create index tasks_open_idx on public.tasks (organization_id, assignee_user_id, due_at) where status = 'open';
create index on public.tasks (lead_id) where lead_id is not null;
create index on public.tasks (contact_id) where contact_id is not null;

-- -----------------------------------------------------------------------------
-- Importação e fila de jobs
-- -----------------------------------------------------------------------------

create table public.imports (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  entity text not null default 'contacts' check (entity in ('contacts')),
  file_name text not null,
  file_size bigint not null,
  -- CSV normalizado (UTF-8, vírgula). Até ~15 MB; apagado ao concluir (LGPD).
  source_text text,
  headers text[] not null default '{}',
  preview jsonb not null default '[]',
  mapping jsonb not null default '{}',
  options jsonb not null default '{}',
  status public.import_status not null default 'mapping',
  total_rows int not null default 0,
  processed_rows int not null default 0,
  created_count int not null default 0,
  updated_count int not null default 0,
  skipped_count int not null default 0,
  error_count int not null default 0,
  errors jsonb not null default '[]',
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (octet_length(source_text) <= 16 * 1024 * 1024)
);
create index on public.imports (organization_id, created_at desc);

-- Fila (ADR 0003/0008): worker contínuo com SKIP LOCKED, acordado por NOTIFY.
-- Só o servidor (service role) lê e escreve. A dead-letter é status = 'dead'.
create table public.jobs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid references public.organizations (id) on delete cascade,  -- null = job de plataforma
  type text not null check (type ~ '^[a-z_]+\.[a-z_]+$'),
  payload jsonb not null default '{}',
  dedupe_key text,
  status public.job_status not null default 'pending',
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5 check (max_attempts between 1 and 50),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index jobs_ready_idx on public.jobs (run_at) where status = 'pending';
create index jobs_running_idx on public.jobs (locked_at) where status = 'running';
create index on public.jobs (organization_id, created_at desc);
-- Um job pendente/em execução por chave de deduplicação.
create unique index jobs_dedupe_active on public.jobs (dedupe_key)
  where dedupe_key is not null and status in ('pending', 'running');

create or replace function app.notify_jobs() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_notify('leadify_jobs', coalesce(new.type, ''));
  return null;
end $$;

create trigger notify_jobs after insert on public.jobs
  for each row when (new.status = 'pending') execute function app.notify_jobs();

-- Enfileira (idempotente pela dedupe_key). Só para triggers/servidor; nunca faz HTTP.
create or replace function app.enqueue_job(p_org uuid, p_type text, p_payload jsonb, p_dedupe text default null,
                                           p_run_at timestamptz default now())
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.jobs (organization_id, type, payload, dedupe_key, run_at)
  values (p_org, p_type, coalesce(p_payload, '{}'), p_dedupe, p_run_at)
  on conflict (dedupe_key) where dedupe_key is not null and status in ('pending', 'running') do nothing;
end $$;

-- -----------------------------------------------------------------------------
-- updated_at, responsáveis, auditoria
-- -----------------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['tags', 'custom_field_defs', 'contacts', 'companies', 'pipelines', 'stages',
                           'loss_reasons', 'stage_task_plans', 'leads', 'lead_notes', 'tasks', 'imports', 'jobs']
  loop
    execute format('create trigger touch_updated_at before update on public.%I
                    for each row execute function app.touch_updated_at()', t);
  end loop;

  foreach t in array array['contacts', 'companies', 'pipelines', 'stages', 'loss_reasons', 'custom_field_defs',
                           'tags', 'stage_task_plans', 'leads', 'tasks']
  loop
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

create trigger owner_is_member before insert or update of owner_user_id on public.contacts
  for each row execute function app.assert_owner_is_member('owner_user_id');
create trigger owner_is_member before insert or update of owner_user_id on public.companies
  for each row execute function app.assert_owner_is_member('owner_user_id');
create trigger owner_is_member before insert or update of owner_user_id on public.leads
  for each row execute function app.assert_owner_is_member('owner_user_id');
create trigger owner_is_member before insert or update of assignee_user_id on public.tasks
  for each row execute function app.assert_owner_is_member('assignee_user_id');

create trigger lead_activities_immutable before update or delete on public.lead_activities
  for each row execute function app.timeline_immutable();

-- -----------------------------------------------------------------------------
-- Regras de leads (status pela etapa, timeline, planos de tarefa)
-- -----------------------------------------------------------------------------

create or replace function app.actor_kind_now() returns public.actor_kind
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('app.actor_kind', true), '')::public.actor_kind,
                  case when auth.uid() is not null then 'user' else 'system' end::public.actor_kind)
$$;

create or replace function app.actor_id_now() returns uuid
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, auth.uid())
$$;

-- Antes de gravar: status/datas derivados da etapa; quem mudou por último.
create or replace function app.lead_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  st record;
begin
  if tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id then
    select is_won, is_lost into st from public.stages where id = new.stage_id;
    new.status := case when st.is_won then 'won' when st.is_lost then 'lost' else 'open' end::public.lead_status;
    if tg_op = 'UPDATE' then
      new.stage_changed_at := now();
    end if;
  end if;
  if new.status = 'won' and (tg_op = 'INSERT' or old.status <> 'won') then new.won_at := now(); end if;
  if new.status = 'lost' and (tg_op = 'INSERT' or old.status <> 'lost') then new.lost_at := now(); end if;
  if new.status = 'open' then
    new.won_at := null; new.lost_at := null; new.lost_reason_id := null; new.lost_reason_note := null;
  end if;
  new.last_change_actor_kind := app.actor_kind_now();
  return new;
end $$;

create trigger lead_before_write before insert or update on public.leads
  for each row execute function app.lead_before_write();

-- Cria as tarefas do plano da etapa (sem duplicar tarefas abertas do mesmo plano).
create or replace function app.apply_stage_task_plans(p_lead public.leads) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.tasks (organization_id, title, description, due_at, priority, lead_id, contact_id,
                            assignee_user_id, stage_task_plan_id, created_by)
  select p.organization_id, p.title, p.description,
         date_trunc('day', now()) + make_interval(days => p.due_in_days) + interval '18 hours',
         p.priority, p_lead.id, p_lead.contact_id, p_lead.owner_user_id, p.id, app.actor_id_now()
    from public.stage_task_plans p
   where p.stage_id = p_lead.stage_id and p.organization_id = p_lead.organization_id and p.active
     and not exists (select 1 from public.tasks t
                      where t.lead_id = p_lead.id and t.stage_task_plan_id = p.id and t.status = 'open');
end $$;

-- Depois de gravar: linha do tempo + planos de tarefa.
create or replace function app.lead_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ak public.actor_kind := app.actor_kind_now();
  aid uuid := app.actor_id_now();
  acts jsonb := '[]';
  a jsonb;
begin
  if tg_op = 'INSERT' then
    acts := acts || jsonb_build_array(jsonb_build_object('kind', 'created',
      'payload', jsonb_build_object('stage_id', new.stage_id, 'pipeline_id', new.pipeline_id, 'value_cents', new.value_cents)));
    perform app.apply_stage_task_plans(new);
  else
    if new.stage_id is distinct from old.stage_id then
      acts := acts || jsonb_build_array(jsonb_build_object('kind', 'stage_changed',
        'payload', jsonb_build_object('from', old.stage_id, 'to', new.stage_id,
                                      'from_pipeline', old.pipeline_id, 'to_pipeline', new.pipeline_id)));
      perform app.apply_stage_task_plans(new);
    end if;
    if new.status is distinct from old.status then
      acts := acts || jsonb_build_array(jsonb_build_object('kind',
        case new.status when 'won' then 'won' when 'lost' then 'lost' else 'reopened' end,
        'payload', jsonb_build_object('lost_reason_id', new.lost_reason_id, 'note', new.lost_reason_note)));
    end if;
    if new.owner_user_id is distinct from old.owner_user_id then
      acts := acts || jsonb_build_array(jsonb_build_object('kind', 'owner_changed',
        'payload', jsonb_build_object('from', old.owner_user_id, 'to', new.owner_user_id)));
    end if;
    if new.value_cents is distinct from old.value_cents then
      acts := acts || jsonb_build_array(jsonb_build_object('kind', 'value_changed',
        'payload', jsonb_build_object('from', old.value_cents, 'to', new.value_cents, 'currency', new.currency)));
    end if;
  end if;

  for a in select * from jsonb_array_elements(acts) loop
    insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
    values (new.organization_id, new.id, a ->> 'kind', ak, aid, a -> 'payload');
  end loop;
  return null;
end $$;

create trigger lead_after_write after insert or update on public.leads
  for each row execute function app.lead_after_write();

create or replace function app.lead_child_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(new);
  k text;
  p jsonb;
begin
  -- to_jsonb evita referenciar colunas que só existem em uma das tabelas.
  if tg_table_name = 'lead_notes' then
    k := 'note_added';
    p := jsonb_build_object('note_id', rec ->> 'id', 'excerpt', left(rec ->> 'body', 140));
  elsif tg_table_name = 'lead_attachments' then
    k := 'attachment_added';
    p := jsonb_build_object('attachment_id', rec ->> 'id', 'file_name', rec ->> 'file_name');
  else
    k := 'task_completed';
    p := jsonb_build_object('task_id', rec ->> 'id', 'title', rec ->> 'title');
  end if;
  insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
  values ((rec ->> 'organization_id')::uuid, (rec ->> 'lead_id')::uuid, k, app.actor_kind_now(), app.actor_id_now(), p);
  return null;
end $$;

create trigger note_activity after insert on public.lead_notes
  for each row execute function app.lead_child_activity();
create trigger attachment_activity after insert on public.lead_attachments
  for each row execute function app.lead_child_activity();
create trigger task_completed_activity after update of status on public.tasks
  for each row when (new.status = 'done' and old.status <> 'done' and new.lead_id is not null)
  execute function app.lead_child_activity();

-- Empresa com CNPJ novo → job de enriquecimento (BrasilAPI) no worker.
create or replace function app.enqueue_company_enrichment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.cnpj is not null and (tg_op = 'INSERT' or new.cnpj is distinct from old.cnpj) then
    perform app.enqueue_job(new.organization_id, 'company.enrich_cnpj',
                            jsonb_build_object('company_id', new.id), 'company.enrich_cnpj:' || new.id);
  end if;
  return null;
end $$;

create trigger enqueue_company_enrichment after insert or update of cnpj on public.companies
  for each row execute function app.enqueue_company_enrichment();

-- Importação confirmada → job.
create or replace function app.enqueue_import() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'queued' and old.status is distinct from 'queued' then
    perform app.enqueue_job(new.organization_id, 'contacts.import',
                            jsonb_build_object('import_id', new.id), 'contacts.import:' || new.id);
  end if;
  return null;
end $$;

create trigger enqueue_import after update of status on public.imports
  for each row execute function app.enqueue_import();

-- -----------------------------------------------------------------------------
-- Funil padrão de toda organização nova
-- -----------------------------------------------------------------------------

create or replace function app.seed_default_crm(p_org uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  pid uuid;
begin
  insert into public.pipelines (organization_id, name, slug, is_default, vocabulary)
  values (p_org, 'Vendas', 'vendas', true,
          '{"lead_singular":"Lead","lead_plural":"Leads","won":"Ganho","lost":"Perdido"}')
  returning id into pid;

  insert into public.stages (organization_id, pipeline_id, name, position, color, win_probability, is_won, is_lost) values
    (p_org, pid, 'Novo',        0, 'gray',   10, false, false),
    (p_org, pid, 'Qualificado', 1, 'blue',   25, false, false),
    (p_org, pid, 'Proposta',    2, 'violet', 50, false, false),
    (p_org, pid, 'Negociação',  3, 'amber',  75, false, false),
    (p_org, pid, 'Ganho',       4, 'green', 100, true,  false),
    (p_org, pid, 'Perdido',     5, 'red',     0, false, true);

  insert into public.loss_reasons (organization_id, name, position) values
    (p_org, 'Preço', 0), (p_org, 'Sem resposta', 1), (p_org, 'Escolheu concorrente', 2),
    (p_org, 'Sem perfil', 3), (p_org, 'Outro', 4);
  return pid;
end $$;

create or replace function public.create_organization(p_name text, p_slug text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  base text;
  candidate text;
  org_id uuid;
  limit_orgs int;
begin
  if uid is null then
    raise exception 'Não autenticado' using errcode = '42501';
  end if;
  select max_orgs_per_user into limit_orgs from public.platform_settings;
  if (select count(*) from public.organizations where created_by = uid) >= limit_orgs then
    raise exception 'Limite de organizações por usuário atingido' using errcode = 'P0001', hint = 'org_limit';
  end if;

  base := coalesce(nullif(app.slugify(coalesce(p_slug, p_name)), ''), 'org');
  candidate := base;
  while exists (select 1 from public.organizations where slug = candidate) loop
    candidate := left(base, 41) || '-' || substr(md5(random()::text), 1, 6);
  end loop;

  insert into public.organizations (name, slug, created_by)
  values (trim(p_name), candidate, uid)
  returning id into org_id;

  insert into public.organization_members (organization_id, user_id, role)
  values (org_id, uid, 'admin');

  perform app.seed_default_crm(org_id);
  return org_id;
end $$;

-- -----------------------------------------------------------------------------
-- Mesclar contatos (manager+): leva leads, tarefas, telefones e vínculos para o
-- contato mantido e marca o outro como mesclado.
-- -----------------------------------------------------------------------------

create or replace function public.merge_contacts(p_keep uuid, p_merge uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  k public.contacts;
  m public.contacts;
begin
  select * into k from public.contacts where id = p_keep for update;
  select * into m from public.contacts where id = p_merge for update;
  if k.id is null or m.id is null or k.organization_id <> m.organization_id or k.id = m.id
     or k.merged_into is not null or m.merged_into is not null then
    raise exception 'Contatos inválidos para mesclar' using errcode = 'P0001', hint = 'merge_invalid';
  end if;
  if not app.has_role(k.organization_id, 'manager') then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;

  update public.leads set contact_id = k.id where contact_id = m.id and organization_id = k.organization_id;
  update public.tasks set contact_id = k.id where contact_id = m.id and organization_id = k.organization_id;
  insert into public.company_people (organization_id, company_id, contact_id, role_title, is_primary)
    select organization_id, company_id, k.id, role_title, is_primary from public.company_people
     where contact_id = m.id on conflict (company_id, contact_id) do nothing;
  delete from public.company_people where contact_id = m.id;
  insert into public.contact_phones (organization_id, contact_id, phone_e164, label)
    select organization_id, k.id, phone_e164, label from public.contact_phones where contact_id = m.id
    on conflict (contact_id, phone_e164) do nothing;
  if m.phone_e164 is not null and m.phone_e164 is distinct from k.phone_e164 then
    insert into public.contact_phones (organization_id, contact_id, phone_e164, label)
    values (k.organization_id, k.id, m.phone_e164, 'mesclado') on conflict (contact_id, phone_e164) do nothing;
  end if;
  delete from public.contact_phones where contact_id = m.id;

  -- Libera os índices únicos antes de completar o contato mantido.
  update public.contacts set merged_into = k.id, phone_e164 = null, cpf_hash = null, cpf_enc = null
   where id = m.id;

  update public.contacts set
    phone_e164 = coalesce(k.phone_e164, m.phone_e164),
    email = coalesce(k.email, m.email),
    cpf_enc = coalesce(k.cpf_enc, m.cpf_enc),
    cpf_hash = coalesce(k.cpf_hash, m.cpf_hash),
    birth_date = coalesce(k.birth_date, m.birth_date),
    address = case when k.address = '{}'::jsonb then m.address else k.address end,
    tags = (select coalesce(array_agg(distinct t), '{}') from unnest(k.tags || m.tags) t),
    custom_fields = m.custom_fields || k.custom_fields,
    owner_user_id = coalesce(k.owner_user_id, m.owner_user_id)
  where id = k.id;

  perform public.log_event(k.organization_id, 'contacts.merged', 'contacts', k.id,
                           jsonb_build_object('merged_id', m.id));
  return k.id;
end $$;

revoke execute on function public.merge_contacts(uuid, uuid) from public, anon;
grant execute on function public.merge_contacts(uuid, uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.tags enable row level security;
alter table public.custom_field_defs enable row level security;
alter table public.contacts enable row level security;
alter table public.contact_phones enable row level security;
alter table public.companies enable row level security;
alter table public.company_people enable row level security;
alter table public.pipelines enable row level security;
alter table public.stages enable row level security;
alter table public.loss_reasons enable row level security;
alter table public.stage_task_plans enable row level security;
alter table public.leads enable row level security;
alter table public.lead_activities enable row level security;
alter table public.lead_notes enable row level security;
alter table public.lead_attachments enable row level security;
alter table public.tasks enable row level security;
alter table public.imports enable row level security;
alter table public.jobs enable row level security;

grant all on public.tags, public.custom_field_defs, public.contacts, public.contact_phones, public.companies,
  public.company_people, public.pipelines, public.stages, public.loss_reasons, public.stage_task_plans,
  public.leads, public.lead_activities, public.lead_notes, public.lead_attachments, public.tasks,
  public.imports, public.jobs to service_role;

-- Catálogos: todos os membros leem; manager+ escreve.
do $$
declare t text;
begin
  foreach t in array array['tags', 'custom_field_defs', 'pipelines', 'stages', 'loss_reasons', 'stage_task_plans']
  loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated
                    using (organization_id = any ((select app.user_org_ids())::uuid[]))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated
                    with check (app.has_role(organization_id, ''manager''))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated
                    using (app.has_role(organization_id, ''manager'')) with check (app.has_role(organization_id, ''manager''))',
                   t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated
                    using (app.has_role(organization_id, ''manager''))', t || '_delete', t);
  end loop;
end $$;
-- Agentes também criam tags novas ao etiquetar (o catálogo é só a lista de nomes/cores).
create policy tags_insert_agent on public.tags for insert to authenticated
  with check (app.has_role(organization_id, 'agent'));

-- contacts: carteira (ADR 0009). cpf_enc / cpf_hash nunca são legíveis por authenticated.
grant select (id, organization_id, name, phone_e164, email, birth_date, address, tags, custom_fields, source,
              source_meta, consent, blocked_at, blocked_reason, anonymized_at, merged_into, force_human,
              ai_authorized_at, owner_user_id, created_by, created_at, updated_at)
  on public.contacts to authenticated;
grant insert (organization_id, name, phone_e164, email, cpf_enc, cpf_hash, birth_date, address, tags, custom_fields,
              source, source_meta, consent, owner_user_id, created_by, force_human)
  on public.contacts to authenticated;
grant update (name, phone_e164, email, cpf_enc, cpf_hash, birth_date, address, tags, custom_fields, consent,
              blocked_at, blocked_reason, owner_user_id, force_human, ai_authorized_at)
  on public.contacts to authenticated;
grant delete on public.contacts to authenticated;

create policy contacts_select on public.contacts for select to authenticated using (
  organization_id = any ((select app.crm_full_org_ids())::uuid[])
  or (organization_id = any ((select app.user_org_ids())::uuid[])
      and (owner_user_id is null or owner_user_id = (select auth.uid())
           or exists (select 1 from public.leads l
                       where l.contact_id = contacts.id and l.owner_user_id = (select auth.uid()))))
);
create policy contacts_insert on public.contacts for insert to authenticated with check (
  app.has_role(organization_id, 'agent')
  and (owner_user_id is null or owner_user_id = auth.uid() or app.has_role(organization_id, 'manager'))
);
create policy contacts_update on public.contacts for update to authenticated
  using (app.has_role(organization_id, 'agent'))
  with check (
    app.has_role(organization_id, 'manager')
    or (app.has_role(organization_id, 'agent')
        and (owner_user_id is null or owner_user_id = auth.uid()
             or organization_id = any ((select app.crm_full_org_ids())::uuid[])
             or exists (select 1 from public.leads l where l.contact_id = contacts.id and l.owner_user_id = auth.uid())))
  );
create policy contacts_delete on public.contacts for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- contact_phones: seguem o contato.
grant select, insert, delete on public.contact_phones to authenticated;
create policy contact_phones_select on public.contact_phones for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_phones.contact_id));
create policy contact_phones_insert on public.contact_phones for insert to authenticated
  with check (app.has_role(organization_id, 'agent')
              and exists (select 1 from public.contacts c where c.id = contact_phones.contact_id));
create policy contact_phones_delete on public.contact_phones for delete to authenticated
  using (app.has_role(organization_id, 'agent')
         and exists (select 1 from public.contacts c where c.id = contact_phones.contact_id));

-- companies / company_people: toda a equipe vê; agent+ escreve; manager+ apaga.
grant select, insert (organization_id, name, legal_name, cnpj, email, phone_e164, website, address, tags,
                      custom_fields, owner_user_id, created_by),
  update (name, legal_name, cnpj, email, phone_e164, website, address, tags, custom_fields, owner_user_id),
  delete on public.companies to authenticated;
create policy companies_select on public.companies for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy companies_insert on public.companies for insert to authenticated
  with check (app.has_role(organization_id, 'agent'));
create policy companies_update on public.companies for update to authenticated
  using (app.has_role(organization_id, 'agent')) with check (app.has_role(organization_id, 'agent'));
create policy companies_delete on public.companies for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

grant select, insert, update (role_title, is_primary), delete on public.company_people to authenticated;
create policy company_people_select on public.company_people for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy company_people_write on public.company_people for insert to authenticated
  with check (app.has_role(organization_id, 'agent'));
create policy company_people_update on public.company_people for update to authenticated
  using (app.has_role(organization_id, 'agent')) with check (app.has_role(organization_id, 'agent'));
create policy company_people_delete on public.company_people for delete to authenticated
  using (app.has_role(organization_id, 'agent'));

-- leads: carteira (ADR 0009).
grant select on public.leads to authenticated;
grant insert (organization_id, pipeline_id, stage_id, contact_id, company_id, title, rank, value_cents, currency,
              recurring_cents, recurring_interval, owner_user_id, expected_close_at, source, source_meta, tags,
              custom_fields, created_by)
  on public.leads to authenticated;
grant update (pipeline_id, stage_id, contact_id, company_id, title, rank, value_cents, currency, recurring_cents,
              recurring_interval, owner_user_id, expected_close_at, lost_reason_id, lost_reason_note, tags,
              custom_fields)
  on public.leads to authenticated;
grant delete on public.leads to authenticated;

create policy leads_select on public.leads for select to authenticated using (
  organization_id = any ((select app.crm_full_org_ids())::uuid[])
  or (organization_id = any ((select app.user_org_ids())::uuid[])
      and (owner_user_id is null or owner_user_id = (select auth.uid())))
);
create policy leads_insert on public.leads for insert to authenticated with check (
  app.has_role(organization_id, 'agent')
  and (owner_user_id is null or owner_user_id = auth.uid() or app.has_role(organization_id, 'manager'))
);
create policy leads_update on public.leads for update to authenticated
  using (app.has_role(organization_id, 'agent'))
  with check (
    app.has_role(organization_id, 'manager')
    or (app.has_role(organization_id, 'agent')
        and (owner_user_id is null or owner_user_id = auth.uid()
             or organization_id = any ((select app.crm_full_org_ids())::uuid[])))
  );
create policy leads_delete on public.leads for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Filhos do lead: visíveis se o lead é visível (a RLS de leads vale dentro do EXISTS).
grant select on public.lead_activities to authenticated;
create policy lead_activities_select on public.lead_activities for select to authenticated
  using (exists (select 1 from public.leads l where l.id = lead_activities.lead_id));

grant select, insert (organization_id, lead_id, body, author_id), update (body), delete on public.lead_notes to authenticated;
create policy lead_notes_select on public.lead_notes for select to authenticated
  using (exists (select 1 from public.leads l where l.id = lead_notes.lead_id));
create policy lead_notes_insert on public.lead_notes for insert to authenticated
  with check (app.has_role(organization_id, 'agent') and author_id = auth.uid()
              and exists (select 1 from public.leads l where l.id = lead_notes.lead_id));
create policy lead_notes_update on public.lead_notes for update to authenticated
  using (author_id = auth.uid() and app.has_role(organization_id, 'agent'))
  with check (author_id = auth.uid());
create policy lead_notes_delete on public.lead_notes for delete to authenticated
  using ((author_id = auth.uid() and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));

grant select, insert (organization_id, lead_id, storage_path, file_name, mime_type, size_bytes, uploaded_by), delete
  on public.lead_attachments to authenticated;
create policy lead_attachments_select on public.lead_attachments for select to authenticated
  using (exists (select 1 from public.leads l where l.id = lead_attachments.lead_id));
create policy lead_attachments_insert on public.lead_attachments for insert to authenticated
  with check (app.has_role(organization_id, 'agent') and uploaded_by = auth.uid()
              and exists (select 1 from public.leads l where l.id = lead_attachments.lead_id));
create policy lead_attachments_delete on public.lead_attachments for delete to authenticated
  using ((uploaded_by = auth.uid() and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));

-- tasks: carteira pelo responsável.
grant select, insert (organization_id, title, description, due_at, priority, lead_id, contact_id, assignee_user_id,
                      recurrence, series_id, created_by),
  update (title, description, due_at, priority, status, completed_at, completed_by, assignee_user_id, recurrence),
  delete on public.tasks to authenticated;
create policy tasks_select on public.tasks for select to authenticated using (
  organization_id = any ((select app.crm_full_org_ids())::uuid[])
  or (organization_id = any ((select app.user_org_ids())::uuid[])
      and (assignee_user_id is null or assignee_user_id = (select auth.uid()) or created_by = (select auth.uid())))
);
create policy tasks_insert on public.tasks for insert to authenticated with check (
  app.has_role(organization_id, 'agent') and created_by = auth.uid()
  and (assignee_user_id is null or assignee_user_id = auth.uid() or app.has_role(organization_id, 'manager'))
);
create policy tasks_update on public.tasks for update to authenticated
  using (app.has_role(organization_id, 'agent'))
  with check (
    app.has_role(organization_id, 'manager')
    or (app.has_role(organization_id, 'agent')
        and (assignee_user_id is null or assignee_user_id = auth.uid() or created_by = auth.uid()
             or organization_id = any ((select app.crm_full_org_ids())::uuid[])))
  );
create policy tasks_delete on public.tasks for delete to authenticated
  using (app.has_role(organization_id, 'manager') or (created_by = auth.uid() and app.has_role(organization_id, 'agent')));

-- imports: manager+ (o conteúdo do arquivo não é legível pela API).
grant select (id, organization_id, entity, file_name, file_size, headers, preview, mapping, options, status, total_rows,
              processed_rows, created_count, updated_count, skipped_count, error_count, errors, started_at,
              finished_at, created_by, created_at, updated_at)
  on public.imports to authenticated;
grant insert (organization_id, entity, file_name, file_size, source_text, headers, preview, total_rows, created_by)
  on public.imports to authenticated;
grant update (mapping, options, status) on public.imports to authenticated;
create policy imports_select on public.imports for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy imports_insert on public.imports for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and created_by = auth.uid());
-- O usuário só move de "mapping" para "queued" ou "canceled"; o resto é do worker.
create policy imports_update on public.imports for update to authenticated
  using (app.has_role(organization_id, 'manager') and status = 'mapping')
  with check (app.has_role(organization_id, 'manager') and status in ('mapping', 'queued', 'canceled'));

-- jobs: só servidor. RLS ligada e sem política para authenticated.

-- Realtime: o kanban escuta mudanças de leads (a RLS vale para o Realtime também).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.leads;
  end if;
end $$;
