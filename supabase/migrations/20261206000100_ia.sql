-- =============================================================================
-- Leadify · Fase 4a · Agente de IA que conversa.
-- Camada de IA e chave por cliente: ADR 0016. Turno do agente no worker: ADR 0018.
-- Custo e orçamento: ADR 0019.
-- =============================================================================

create type public.ai_provider as enum ('anthropic', 'openai', 'fake');
create type public.ai_purpose as enum ('conversa', 'embedding', 'transcricao', 'leitura_midia');
create type public.ai_credential_status as enum ('unchecked', 'valid', 'invalid');
create type public.ai_agent_status as enum ('active', 'paused', 'archived');
create type public.ai_run_status as enum ('running', 'replied', 'handoff', 'skipped', 'failed', 'budget_blocked', 'superseded');
create type public.ai_alert_kind as enum ('budget_warning', 'budget_exceeded', 'credential_invalid', 'provider_error');
create type public.agent_case_status as enum ('open', 'resolved');

-- -----------------------------------------------------------------------------
-- Provedores, credenciais (BYOK) e finalidades
-- -----------------------------------------------------------------------------

create table public.ai_provider_credentials (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  provider public.ai_provider not null,
  name text not null check (char_length(name) between 1 and 80),
  -- Chave do provedor, cifrada com a chave de segredos (ADR 0016). Nunca legível por authenticated.
  api_key_enc text not null,
  key_last4 text not null default '' check (char_length(key_last4) <= 4),
  status public.ai_credential_status not null default 'unchecked',
  status_detail text,
  checked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);

create table public.ai_purpose_bindings (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  purpose public.ai_purpose not null,
  credential_id uuid not null,
  -- Modelo da finalidade. Para "conversa", vale o da versão do agente.
  model text check (model is null or char_length(model) between 1 and 100),
  updated_at timestamptz not null default now(),
  primary key (organization_id, purpose),
  foreign key (organization_id, credential_id) references public.ai_provider_credentials (organization_id, id) on delete cascade
);

-- Chave nova ou trocada: volta a "não verificada" e o worker testa.
create or replace function app.ai_credential_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.api_key_enc is distinct from old.api_key_enc then
    new.status := 'unchecked';
    new.status_detail := null;
    new.checked_at := null;
  end if;
  return new;
end $$;

create trigger ai_credential_before_write before insert or update on public.ai_provider_credentials
  for each row execute function app.ai_credential_before_write();

create or replace function app.ai_credential_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.api_key_enc is distinct from old.api_key_enc then
    perform app.enqueue_job(new.organization_id, 'ai.credential_check', jsonb_build_object('credential_id', new.id),
                            'ai.credential_check:' || new.id);
  end if;
  return null;
end $$;

create trigger ai_credential_after_write after insert or update of api_key_enc on public.ai_provider_credentials
  for each row execute function app.ai_credential_after_write();

-- -----------------------------------------------------------------------------
-- Agentes e versões
-- -----------------------------------------------------------------------------

create table public.ai_agents (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  status public.ai_agent_status not null default 'active',
  published_version_id uuid,
  -- Só "autonomous" na 4a (decisão do dono, ADR 0018). "suggest" fica para quando for pedido.
  operation_mode text not null default 'autonomous' check (operation_mode in ('autonomous')),
  -- Para onde a conversa vai quando passa para humano (nulo = mantém o setor da conversa).
  handoff_sector_id uuid,
  silence_hours int not null default 24 check (silence_hours between 1 and 720),
  reply_delay_seconds int not null default 8 check (reply_delay_seconds between 0 and 120),
  max_replies_per_hour int not null default 20 check (max_replies_per_hour between 1 and 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, handoff_sector_id) references public.sectors (organization_id, id) on delete set null (handoff_sector_id)
);
create unique index ai_agents_name_unique on public.ai_agents (organization_id, lower(name)) where status <> 'archived';

create table public.ai_agent_versions (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  agent_id uuid not null,
  version int not null check (version > 0),
  system_prompt text not null check (char_length(btrim(system_prompt)) between 1 and 20000),
  model text not null default 'claude-sonnet-5-5' check (char_length(model) between 1 and 100),
  effort text not null default 'low' check (effort in ('low', 'medium', 'high')),
  tools text[] not null default array['atualizar_contato', 'salvar_lead', 'criar_tarefa', 'transferir_para_humano']
    check (tools <@ array['atualizar_contato', 'salvar_lead', 'criar_tarefa', 'transferir_para_humano']),
  -- {"allowed_domains": ["clinicasorriso.com.br"], "blocked_terms": ["desconto"]}
  guardrails jsonb not null default '{"allowed_domains": [], "blocked_terms": []}'
    check (jsonb_typeof(guardrails) = 'object'),
  notes text not null default '' check (char_length(notes) <= 500),
  published_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (agent_id, version),
  foreign key (organization_id, agent_id) references public.ai_agents (organization_id, id) on delete cascade
);

alter table public.ai_agents
  add foreign key (organization_id, published_version_id)
    references public.ai_agent_versions (organization_id, id) on delete set null (published_version_id);

-- Número da versão: o próximo do agente (trava o agente para não repetir).
create or replace function app.ai_version_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.ai_agents where id = new.agent_id for update;
  select coalesce(max(version), 0) + 1 into new.version from public.ai_agent_versions where agent_id = new.agent_id;
  new.published_at := null;
  return new;
end $$;

create trigger ai_version_before_insert before insert on public.ai_agent_versions
  for each row execute function app.ai_version_before_insert();

-- Versão publicada é imutável (é o que respondeu aos clientes); rascunho pode ser editado.
create or replace function app.ai_version_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    -- Apagar o agente ou a organização (cascata, profundidade > 1) leva as versões junto.
    if old.published_at is not null and pg_trigger_depth() < 2 then
      raise exception 'Versão já publicada não pode ser apagada.' using errcode = 'P0001', hint = 'validation';
    end if;
    return old;
  end if;
  if old.published_at is not null and (new.system_prompt, new.model, new.effort, new.tools, new.guardrails, new.agent_id)
       is distinct from (old.system_prompt, old.model, old.effort, old.tools, old.guardrails, old.agent_id) then
    raise exception 'Versão já publicada não pode ser alterada: crie uma nova.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

create trigger ai_version_guard before update or delete on public.ai_agent_versions
  for each row execute function app.ai_version_guard();

-- Publicar = apontar o agente para a versão (que precisa ser dele) e marcar a data.
create or replace function app.ai_agent_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.published_version_id is not null
     and (tg_op = 'INSERT' or new.published_version_id is distinct from old.published_version_id) then
    if not exists (select 1 from public.ai_agent_versions v
                    where v.id = new.published_version_id and v.agent_id = new.id) then
      raise exception 'A versão precisa ser deste agente.' using errcode = 'P0001', hint = 'validation';
    end if;
    update public.ai_agent_versions set published_at = coalesce(published_at, now())
     where id = new.published_version_id;
  end if;
  return new;
end $$;

create trigger ai_agent_before_write before insert or update of published_version_id on public.ai_agents
  for each row execute function app.ai_agent_before_write();

-- -----------------------------------------------------------------------------
-- Número → agente padrão; conversa → agente (FK prevista desde a 3a) e handoff
-- -----------------------------------------------------------------------------

alter table public.channel_sessions
  add column default_ai_agent_id uuid,
  add foreign key (organization_id, default_ai_agent_id)
    references public.ai_agents (organization_id, id) on delete set null (default_ai_agent_id);
grant select (default_ai_agent_id) on public.channel_sessions to authenticated;
grant update (default_ai_agent_id) on public.channel_sessions to authenticated;

alter table public.conversations
  add column last_handoff_at timestamptz,
  add column last_handoff_reason text check (char_length(last_handoff_reason) <= 500),
  add foreign key (organization_id, assignee_agent_id) references public.ai_agents (organization_id, id);
create index conversations_ai_idx on public.conversations (organization_id, assignee_agent_id)
  where assignee_kind = 'ai_agent';

-- O atendente passa a ver as conversas da IA do setor dele (para acompanhar e assumir).
create or replace function app.conversation_visible_v2(p_org uuid, p_assignee_kind public.assignee_kind,
                                                       p_assignee uuid, p_contact uuid, p_sector uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_org = any ((select app.crm_full_org_ids())::uuid[])
      or (p_org = any ((select app.user_org_ids())::uuid[])
          and (p_assignee = (select auth.uid())
               or ((p_assignee_kind is null or p_assignee_kind = 'ai_agent')
                   and (p_sector is null or p_sector = any ((select app.user_sector_ids())::uuid[]))
                   and exists (select 1 from public.contacts c where c.id = p_contact))
               or (p_sector is not null and p_sector = any ((select app.user_sector_ids(true))::uuid[]))
               or exists (select 1 from public.contacts c
                           where c.id = p_contact and c.owner_user_id = (select auth.uid()))))
$$;

-- -----------------------------------------------------------------------------
-- Execuções, chamadas ao modelo, passos e guardrails
-- -----------------------------------------------------------------------------

create table public.ai_agent_runs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- Nulo nas conversas simuladas da aba "Testar".
  conversation_id uuid,
  agent_id uuid not null,
  version_id uuid,
  is_test boolean not null default false,
  status public.ai_run_status not null default 'running',
  reason text check (char_length(reason) <= 500),
  trigger_message_ids uuid[] not null default '{}',
  reply_message_ids uuid[] not null default '{}',
  cost_usd_micros bigint not null default 0 check (cost_usd_micros >= 0),
  latency_ms int,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, agent_id) references public.ai_agents (organization_id, id) on delete cascade,
  foreign key (organization_id, version_id) references public.ai_agent_versions (organization_id, id) on delete set null (version_id)
);
create index on public.ai_agent_runs (organization_id, started_at desc);
create index on public.ai_agent_runs (conversation_id, started_at desc);

-- Passos do turno (contexto, ferramentas, guardrails). Tem conteúdo da conversa: retenção de 90 dias.
create table public.agent_turn_traces (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid not null,
  steps jsonb not null default '[]' check (jsonb_typeof(steps) = 'array'),
  created_at timestamptz not null default now(),
  unique (run_id),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete cascade
);
create index on public.agent_turn_traces (created_at);

create table public.llm_calls (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid,
  provider public.ai_provider not null,
  model text not null,
  purpose public.ai_purpose not null,
  input_tokens int not null default 0 check (input_tokens >= 0),
  output_tokens int not null default 0 check (output_tokens >= 0),
  cache_read_tokens int not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens int not null default 0 check (cache_write_tokens >= 0),
  cost_usd_micros bigint not null default 0 check (cost_usd_micros >= 0),
  stop_reason text,
  request_id text,
  latency_ms int,
  error text,
  created_at timestamptz not null default now(),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete set null (run_id)
);
create index llm_calls_month_idx on public.llm_calls (organization_id, created_at);
create index on public.llm_calls (run_id);

create table public.before_send_traces (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid not null,
  guardrail text not null,
  passed boolean not null,
  detail text check (char_length(detail) <= 500),
  created_at timestamptz not null default now(),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete cascade
);
create index on public.before_send_traces (run_id);

-- -----------------------------------------------------------------------------
-- Preços (plataforma), orçamento e alertas (ADR 0019)
-- -----------------------------------------------------------------------------

create table public.ai_pricing (
  id uuid primary key default app.uuid_v7(),
  provider public.ai_provider not null,
  model text not null,
  -- Micro-dólares (1e-6 USD) por milhão de tokens.
  input_per_mtok_micros bigint not null check (input_per_mtok_micros >= 0),
  output_per_mtok_micros bigint not null check (output_per_mtok_micros >= 0),
  cache_read_per_mtok_micros bigint not null check (cache_read_per_mtok_micros >= 0),
  cache_write_per_mtok_micros bigint not null check (cache_write_per_mtok_micros >= 0),
  effective_from timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (provider, model, effective_from)
);

-- Preços conferidos em 2026-12-03 (Haiku: cache estimado em 10%/125% da entrada; conferir).
insert into public.ai_pricing (provider, model, input_per_mtok_micros, output_per_mtok_micros,
                               cache_read_per_mtok_micros, cache_write_per_mtok_micros, effective_from) values
  ('anthropic', 'claude-sonnet-5-5', 2000000, 10000000, 100000, 2500000, '2026-01-01'),
  ('anthropic', 'claude-opus-5-5', 4000000, 20000000, 200000, 5000000, '2026-01-01'),
  ('anthropic', 'claude-haiku-5-5', 100000, 500000, 10000, 125000, '2026-01-01'),
  -- Provedor falso (testes e demonstração): preço do Sonnet, para o orçamento ser testável.
  ('fake', 'fake', 2000000, 10000000, 100000, 2500000, '2026-01-01');

create table public.ai_budgets (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  monthly_limit_cents bigint not null check (monthly_limit_cents >= 0),
  currency char(3) not null default 'USD' check (currency = 'USD'),
  alert_percent int not null default 80 check (alert_percent between 1 and 100),
  hard_stop boolean not null default true,
  updated_at timestamptz not null default now()
);

create table public.ai_alerts (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind public.ai_alert_kind not null,
  -- Mês (YYYY-MM) dos alertas de orçamento: um de cada tipo por mês.
  period text check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  message text not null check (char_length(message) <= 500),
  created_at timestamptz not null default now(),
  acknowledged_by uuid references auth.users (id) on delete set null,
  acknowledged_at timestamptz
);
create unique index ai_alerts_period_unique on public.ai_alerts (organization_id, kind, period) where period is not null;
create index on public.ai_alerts (organization_id, created_at desc) where acknowledged_at is null;

-- -----------------------------------------------------------------------------
-- Casos (conversas passadas para humano)
-- -----------------------------------------------------------------------------

create table public.agent_cases (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  agent_id uuid not null,
  run_id uuid,
  reason text not null check (char_length(reason) between 1 and 500),
  summary text not null default '' check (char_length(summary) <= 2000),
  status public.agent_case_status not null default 'open',
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, agent_id) references public.ai_agents (organization_id, id) on delete cascade,
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete set null (run_id),
  check ((status = 'resolved') = (resolved_at is not null))
);
create index on public.agent_cases (conversation_id, created_at desc);
create index on public.agent_cases (organization_id, created_at desc) where status = 'open';

-- -----------------------------------------------------------------------------
-- Turno do agente (ADR 0018): espera de alguns segundos, empurrada a cada mensagem nova.
-- Com um turno rodando, o insert não entra (dedupe); o próprio turno vê a mensagem nova
-- e se reagenda. Trigger nunca faz HTTP.
-- -----------------------------------------------------------------------------

create or replace function app.enqueue_agent_turn(p_org uuid, p_conversation uuid, p_delay_seconds int)
returns void language plpgsql security definer set search_path = '' as $$
declare
  key text := 'agent.turn:' || p_conversation;
begin
  update public.jobs set run_at = now() + make_interval(secs => p_delay_seconds)
   where dedupe_key = key and status = 'pending';
  if not found then
    perform app.enqueue_job(p_org, 'agent.turn', jsonb_build_object('conversation_id', p_conversation), key,
                            now() + make_interval(secs => p_delay_seconds));
  end if;
end $$;

create or replace function app.message_ai_hooks() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  c record;
  silence int;
begin
  select cv.id, cv.organization_id, cv.assignee_kind, cv.assignee_agent_id, cv.bot_silenced_until,
         a.reply_delay_seconds, a.silence_hours
    into c
    from public.conversations cv
    left join public.ai_agents a on a.id = cv.assignee_agent_id
   where cv.id = new.conversation_id;
  if c.assignee_kind is distinct from 'ai_agent' then
    return null;
  end if;

  if new.direction = 'in' then
    if c.bot_silenced_until is null or c.bot_silenced_until <= now() then
      perform app.enqueue_agent_turn(c.organization_id, c.id, coalesce(c.reply_delay_seconds, 8));
    end if;
  elsif new.sent_via = 'user' then
    -- Atendente respondeu numa conversa da IA: ele assume (pelo celular, vai para a fila).
    silence := coalesce(c.silence_hours, 24);
    perform set_config('app.assignment_reason',
                       case when new.sent_by is not null then 'Atendente respondeu: assumiu da IA'
                            else 'Respondida pelo celular: saiu da IA' end, true);
    update public.conversations set
      assignee_kind = case when new.sent_by is not null then 'user'::public.assignee_kind end,
      assignee_user_id = new.sent_by,
      assignee_agent_id = null,
      bot_silenced_until = now() + make_interval(hours => silence)
     where id = c.id;
    perform set_config('app.assignment_reason', '', true);
  end if;
  return null;
end $$;

create trigger message_ai_hooks after insert on public.messages
  for each row when (new.direction = 'in' or new.sent_via = 'user')
  execute function app.message_ai_hooks();

-- -----------------------------------------------------------------------------
-- Assumir da IA e devolver para a IA (RPC): validação e motivo no histórico.
-- -----------------------------------------------------------------------------

create or replace function public.take_over_conversation(p_conversation uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
  silence int;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if c.id is null
     or not app.conversation_visible_v2(c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id) then
    raise exception 'Conversa não encontrada' using errcode = 'P0002';
  end if;
  if not app.has_role(c.organization_id, 'agent') then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  if c.assignee_kind is distinct from 'ai_agent' then
    raise exception 'Esta conversa não está com a IA.' using errcode = 'P0001', hint = 'validation';
  end if;
  if char_length(coalesce(p_reason, '')) > 500 then
    raise exception 'Motivo com mais de 500 caracteres.' using errcode = 'P0001', hint = 'validation';
  end if;
  select silence_hours into silence from public.ai_agents where id = c.assignee_agent_id;

  perform set_config('app.assignment_reason', coalesce(nullif(btrim(p_reason), ''), 'Assumiu da IA'), true);
  update public.conversations set
    assignee_kind = 'user', assignee_user_id = auth.uid(), assignee_agent_id = null,
    bot_silenced_until = now() + make_interval(hours => coalesce(silence, 24)),
    snooze_until = null
   where id = c.id;
  perform set_config('app.assignment_reason', '', true);
  delete from public.jobs where dedupe_key = 'agent.turn:' || c.id and status = 'pending';
end $$;

create or replace function public.return_conversation_to_ai(p_conversation uuid, p_agent uuid default null,
                                                            p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
  agent public.ai_agents;
  last_dir public.message_direction;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if c.id is null
     or not app.conversation_visible_v2(c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id) then
    raise exception 'Conversa não encontrada' using errcode = 'P0002';
  end if;
  if not app.has_role(c.organization_id, 'agent') then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  if c.assignee_kind = 'user' and c.assignee_user_id is distinct from auth.uid()
     and not app.has_role(c.organization_id, 'manager') then
    raise exception 'Só quem está com a conversa (ou um gerente) devolve para a IA.' using errcode = '42501';
  end if;
  if char_length(coalesce(p_reason, '')) > 500 then
    raise exception 'Motivo com mais de 500 caracteres.' using errcode = 'P0001', hint = 'validation';
  end if;

  select a.* into agent from public.ai_agents a
   where a.organization_id = c.organization_id
     and a.id = coalesce(p_agent, (select ch.default_ai_agent_id from public.channel_sessions ch
                                    where ch.id = c.channel_session_id));
  if agent.id is null then
    raise exception 'Este número não tem agente de IA. Escolha um agente.' using errcode = 'P0001', hint = 'validation';
  end if;
  if agent.status <> 'active' or agent.published_version_id is null then
    raise exception 'O agente precisa estar ativo e com uma versão publicada.' using errcode = 'P0001', hint = 'validation';
  end if;
  if exists (select 1 from public.contacts ct where ct.id = c.contact_id and ct.force_human) then
    raise exception 'Este contato está marcado como "IA nunca responde".' using errcode = 'P0001', hint = 'validation';
  end if;

  perform set_config('app.assignment_reason', coalesce(nullif(btrim(p_reason), ''), 'Devolvida para a IA'), true);
  update public.conversations set
    assignee_kind = 'ai_agent', assignee_agent_id = agent.id, assignee_user_id = null, bot_silenced_until = null
   where id = c.id;
  perform set_config('app.assignment_reason', '', true);
  update public.contacts set ai_authorized_at = coalesce(ai_authorized_at, now()) where id = c.contact_id;

  -- Cliente esperando resposta: a IA responde agora.
  select direction into last_dir from public.messages where conversation_id = c.id order by sent_at desc, id desc limit 1;
  if last_dir = 'in' then
    perform app.enqueue_agent_turn(c.organization_id, c.id, 0);
  end if;
end $$;

revoke execute on function public.take_over_conversation(uuid, text) from public, anon;
revoke execute on function public.return_conversation_to_ai(uuid, uuid, text) from public, anon;
grant execute on function public.take_over_conversation(uuid, text) to authenticated, service_role;
grant execute on function public.return_conversation_to_ai(uuid, uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- updated_at, auditoria, sinais
-- -----------------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['ai_provider_credentials', 'ai_purpose_bindings', 'ai_agents', 'ai_budgets', 'agent_cases'] loop
    execute format('create trigger touch_updated_at before update on public.%I
                    for each row execute function app.touch_updated_at()', t);
  end loop;
  -- Configuração e casos são decisões de alguém; execuções e chamadas já são o próprio registro.
  foreach t in array array['ai_provider_credentials', 'ai_agents', 'ai_agent_versions', 'agent_cases'] loop
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

-- Tabelas sem coluna "id": o diff vai para a auditoria com entity_id nulo.
create trigger audit_row after insert or update or delete on public.ai_purpose_bindings
  for each row execute function app.audit_row();
create trigger audit_row after insert or update or delete on public.ai_budgets
  for each row execute function app.audit_row();

create trigger signal_case after insert or update on public.agent_cases
  for each row execute function app.signal_conversation_child();
create trigger signal_ai_run after insert or update of status on public.ai_agent_runs
  for each row execute function app.signal_row('ai_run');
create trigger signal_ai_alert after insert or update on public.ai_alerts
  for each row execute function app.signal_row('ai_alert');

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.ai_provider_credentials enable row level security;
alter table public.ai_purpose_bindings enable row level security;
alter table public.ai_agents enable row level security;
alter table public.ai_agent_versions enable row level security;
alter table public.ai_agent_runs enable row level security;
alter table public.agent_turn_traces enable row level security;
alter table public.llm_calls enable row level security;
alter table public.before_send_traces enable row level security;
alter table public.ai_pricing enable row level security;
alter table public.ai_budgets enable row level security;
alter table public.ai_alerts enable row level security;
alter table public.agent_cases enable row level security;

grant all on public.ai_provider_credentials, public.ai_purpose_bindings, public.ai_agents, public.ai_agent_versions,
  public.ai_agent_runs, public.agent_turn_traces, public.llm_calls, public.before_send_traces, public.ai_pricing,
  public.ai_budgets, public.ai_alerts, public.agent_cases to service_role;

-- Credenciais: só admin. A chave cifrada nunca é legível por authenticated (grant por coluna).
grant select (id, organization_id, provider, name, key_last4, status, status_detail, checked_at, created_by,
              created_at, updated_at)
  on public.ai_provider_credentials to authenticated;
grant insert (organization_id, provider, name, api_key_enc, key_last4, created_by),
  update (name, api_key_enc, key_last4), delete
  on public.ai_provider_credentials to authenticated;
create policy ai_credentials_select on public.ai_provider_credentials for select to authenticated
  using (app.has_role(organization_id, 'admin'));
create policy ai_credentials_insert on public.ai_provider_credentials for insert to authenticated
  with check (app.has_role(organization_id, 'admin') and created_by = auth.uid());
create policy ai_credentials_update on public.ai_provider_credentials for update to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));
create policy ai_credentials_delete on public.ai_provider_credentials for delete to authenticated
  using (app.has_role(organization_id, 'admin'));

-- Finalidades: gerente vê (para saber se a IA está configurada); admin escolhe.
grant select, insert (organization_id, purpose, credential_id, model), update (credential_id, model), delete
  on public.ai_purpose_bindings to authenticated;
create policy ai_bindings_select on public.ai_purpose_bindings for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_bindings_write on public.ai_purpose_bindings for all to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));

-- Agentes: todos os membros veem (nome no selo da inbox, devolver para a IA); gerente administra.
grant select, insert (organization_id, name, description, status, handoff_sector_id, silence_hours, reply_delay_seconds,
                      max_replies_per_hour, created_by),
  update (name, description, status, published_version_id, handoff_sector_id, silence_hours, reply_delay_seconds,
          max_replies_per_hour)
  on public.ai_agents to authenticated;
create policy ai_agents_select on public.ai_agents for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy ai_agents_insert on public.ai_agents for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and created_by = auth.uid());
create policy ai_agents_update on public.ai_agents for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

-- Versões (prompt): só gerente+.
grant select, insert (organization_id, agent_id, system_prompt, model, effort, tools, guardrails, notes, created_by),
  update (system_prompt, model, effort, tools, guardrails, notes), delete
  on public.ai_agent_versions to authenticated;
create policy ai_versions_select on public.ai_agent_versions for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_versions_insert on public.ai_agent_versions for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and created_by = auth.uid());
create policy ai_versions_update on public.ai_agent_versions for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy ai_versions_delete on public.ai_agent_versions for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Execuções, passos, chamadas e guardrails: gerente+ lê; só o worker escreve.
grant select on public.ai_agent_runs, public.agent_turn_traces, public.llm_calls, public.before_send_traces
  to authenticated;
create policy ai_runs_select on public.ai_agent_runs for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_traces_select on public.agent_turn_traces for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy llm_calls_select on public.llm_calls for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy before_send_select on public.before_send_traces for select to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Preços: todos leem (estimativas na tela); só platform admin altera.
grant select, insert, update on public.ai_pricing to authenticated;
create policy ai_pricing_select on public.ai_pricing for select to authenticated using (true);
create policy ai_pricing_insert on public.ai_pricing for insert to authenticated with check (app.is_platform_admin());
create policy ai_pricing_update on public.ai_pricing for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());

-- Orçamento: gerente vê; admin define.
grant select, insert (organization_id, monthly_limit_cents, alert_percent, hard_stop),
  update (monthly_limit_cents, alert_percent, hard_stop), delete
  on public.ai_budgets to authenticated;
create policy ai_budgets_select on public.ai_budgets for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_budgets_write on public.ai_budgets for all to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));

-- Alertas: gerente vê e marca como visto.
grant select, update (acknowledged_by, acknowledged_at) on public.ai_alerts to authenticated;
create policy ai_alerts_select on public.ai_alerts for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_alerts_update on public.ai_alerts for update to authenticated
  using (app.has_role(organization_id, 'manager'))
  with check (app.has_role(organization_id, 'manager') and acknowledged_by = auth.uid());

-- Casos: seguem a conversa; atendente+ resolve.
grant select, update (status, resolved_by, resolved_at) on public.agent_cases to authenticated;
create policy agent_cases_select on public.agent_cases for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = agent_cases.conversation_id));
create policy agent_cases_update on public.agent_cases for update to authenticated
  using (app.has_role(organization_id, 'agent')
         and exists (select 1 from public.conversations c where c.id = agent_cases.conversation_id))
  with check (app.has_role(organization_id, 'agent')
              and (status = 'open' or resolved_by = auth.uid()));
