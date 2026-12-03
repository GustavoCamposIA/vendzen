-- =============================================================================
-- Fase 5b — Automações QUANDO/SE/ENTÃO (ADR 0023)
--
-- Triggers gravam eventos de domínio (só ids) no mesmo commit da mudança, e só quando a
-- organização tem regra ativa daquele gatilho. Cada evento vira um job
-- `automation.dispatch`; o worker avalia as regras, cria uma execução por (regra, evento)
-- e roda as ações em ordem, com recibo por passo. Gatilhos de tempo nascem da varredura
-- `automation.sweep` (a cada 5 min), com dedupe_key que dispara uma vez por "parada".
-- =============================================================================

create table public.automation_rules (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  trigger text not null check (trigger in (
    'lead.created', 'lead.stage_changed', 'lead.won', 'lead.lost', 'lead.tag_added', 'lead.tag_removed',
    'contact.tag_added', 'contact.tag_removed', 'message.received', 'conversation.resolved', 'capture.received',
    'lead.idle', 'date.reached', 'conversation.no_reply')),
  trigger_params jsonb not null default '{}' check (jsonb_typeof(trigger_params) = 'object'),
  conditions jsonb not null default '{"mode":"all","items":[]}' check (jsonb_typeof(conditions) = 'object'),
  actions jsonb not null default '[]' check (jsonb_typeof(actions) = 'array' and jsonb_array_length(actions) <= 20),
  status text not null default 'pausada' check (status in ('pausada', 'ativa', 'pausada_por_erro')),
  max_per_contact int not null default 1 check (max_per_contact between 1 and 1000),
  window_hours int not null default 24 check (window_hours between 1 and 8760),
  -- Número de saída do "enviar WhatsApp" (nulo = o da última conversa do contato).
  channel_session_id uuid,
  -- Assina o "chamar webhook" (X-Leadify-Signature). Gerado pelo servidor; nunca legível por authenticated.
  webhook_secret_enc text,
  consecutive_failures int not null default 0,
  last_error text,
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, channel_session_id) references public.channel_sessions (organization_id, id) on delete set null (channel_session_id)
);
create index automation_rules_active_idx on public.automation_rules (organization_id, trigger) where status = 'ativa';
create index on public.automation_rules (organization_id, created_at desc);

-- Eventos de domínio: só ids e dados pequenos (etapa de/para, nome da tag). Retenção de 90 dias.
create table public.domain_events (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null,
  -- Gatilho de tempo: o evento é de uma regra só.
  rule_id uuid,
  dedupe_key text check (char_length(dedupe_key) <= 300),
  contact_id uuid,
  lead_id uuid,
  conversation_id uuid,
  message_id uuid,
  capture_id uuid,
  data jsonb not null default '{}',
  -- Quantas automações em cadeia levaram a este evento (laço para em 3).
  depth int not null default 0,
  actor_kind public.actor_kind not null,
  actor_id uuid,
  created_at timestamptz not null default now()
);
create unique index domain_events_dedupe on public.domain_events (organization_id, dedupe_key) where dedupe_key is not null;
create index on public.domain_events (created_at);

create table public.automation_runs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  rule_id uuid not null,
  event_id uuid not null,
  trigger text not null,
  contact_id uuid,
  lead_id uuid,
  conversation_id uuid,
  status text not null default 'executando' check (status in ('executando', 'ok', 'erro', 'retida', 'pulada')),
  reason text check (char_length(reason) <= 500),
  next_step int not null default 0,
  resume_at timestamptz,
  depth int not null default 0,
  test boolean not null default false,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (organization_id, id),
  unique (rule_id, event_id),
  foreign key (organization_id, rule_id) references public.automation_rules (organization_id, id) on delete cascade
);
create index on public.automation_runs (organization_id, started_at desc);
create index on public.automation_runs (rule_id, started_at desc);
create index on public.automation_runs (rule_id, contact_id, started_at desc) where status <> 'pulada';

create table public.automation_run_steps (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid not null,
  position int not null check (position >= 0),
  action text not null,
  status text not null check (status in ('ok', 'pulada', 'erro', 'aguardando')),
  result jsonb not null default '{}',
  error text check (char_length(error) <= 1000),
  attempts int not null default 1,
  finished_at timestamptz not null default now(),
  unique (run_id, position),
  foreign key (organization_id, run_id) references public.automation_runs (organization_id, id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- Regras
-- -----------------------------------------------------------------------------

create trigger touch_updated_at before update on public.automation_rules
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.automation_rules
  for each row execute function app.audit_row();

-- Ativar grava quem revisou; voltar a ativar zera as falhas seguidas.
create or replace function app.automation_rule_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'ativa' and (tg_op = 'INSERT' or old.status is distinct from 'ativa') then
    new.reviewed_by := coalesce(auth.uid(), new.reviewed_by);
    new.reviewed_at := now();
    new.consecutive_failures := 0;
  end if;
  return new;
end $$;

create trigger automation_rule_before_write before insert or update of status on public.automation_rules
  for each row execute function app.automation_rule_before_write();

-- Grava o evento (e o job) só se houver regra ativa daquele gatilho: quem não usa não paga.
create or replace function app.emit_domain_event(p_org uuid, p_kind text, p_contact uuid default null,
                                                 p_lead uuid default null, p_conversation uuid default null,
                                                 p_message uuid default null, p_capture uuid default null,
                                                 p_data jsonb default '{}', p_rule uuid default null,
                                                 p_dedupe text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  eid uuid;
begin
  if p_rule is null and not exists (select 1 from public.automation_rules r
                                     where r.organization_id = p_org and r.trigger = p_kind and r.status = 'ativa') then
    return null;
  end if;
  insert into public.domain_events (organization_id, kind, rule_id, dedupe_key, contact_id, lead_id, conversation_id,
                                    message_id, capture_id, data, depth, actor_kind, actor_id)
  values (p_org, p_kind, p_rule, p_dedupe, p_contact, p_lead, p_conversation, p_message, p_capture,
          coalesce(p_data, '{}'), coalesce(nullif(current_setting('app.automation_depth', true), '')::int, 0),
          app.actor_kind_now(), app.actor_id_now())
  on conflict (organization_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into eid;
  if eid is not null then
    perform app.enqueue_job(p_org, 'automation.dispatch', jsonb_build_object('event_id', eid), 'automation.dispatch:' || eid);
  end if;
  return eid;
end $$;
revoke execute on function app.emit_domain_event(uuid, text, uuid, uuid, uuid, uuid, uuid, jsonb, uuid, text) from public;

create or replace function app.emit_tag_events(p_org uuid, p_prefix text, p_contact uuid, p_lead uuid,
                                               p_old text[], p_new text[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  t text;
begin
  for t in select x from unnest(p_new) x where not (x = any (coalesce(p_old, '{}'))) loop
    perform app.emit_domain_event(p_org, p_prefix || '.tag_added', p_contact, p_lead, p_data => jsonb_build_object('tag', t));
  end loop;
  for t in select x from unnest(coalesce(p_old, '{}')) x where not (x = any (p_new)) loop
    perform app.emit_domain_event(p_org, p_prefix || '.tag_removed', p_contact, p_lead, p_data => jsonb_build_object('tag', t));
  end loop;
end $$;

create or replace function app.lead_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform app.emit_domain_event(new.organization_id, 'lead.created', new.contact_id, new.id,
      p_data => jsonb_build_object('pipeline_id', new.pipeline_id, 'stage_id', new.stage_id, 'source', new.source));
    perform app.emit_tag_events(new.organization_id, 'lead', new.contact_id, new.id, '{}', new.tags);
    return null;
  end if;
  if new.stage_id is distinct from old.stage_id then
    perform app.emit_domain_event(new.organization_id, 'lead.stage_changed', new.contact_id, new.id,
      p_data => jsonb_build_object('pipeline_id', new.pipeline_id, 'from', old.stage_id, 'to', new.stage_id));
  end if;
  if new.status is distinct from old.status and new.status in ('won', 'lost') then
    perform app.emit_domain_event(new.organization_id, 'lead.' || new.status::text, new.contact_id, new.id,
      p_data => jsonb_build_object('pipeline_id', new.pipeline_id, 'stage_id', new.stage_id));
  end if;
  if new.tags is distinct from old.tags then
    perform app.emit_tag_events(new.organization_id, 'lead', new.contact_id, new.id, old.tags, new.tags);
  end if;
  return null;
end $$;

create trigger lead_domain_events after insert or update on public.leads
  for each row execute function app.lead_domain_events();

create or replace function app.contact_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_tag_events(new.organization_id, 'contact', new.id, null,
                              case when tg_op = 'INSERT' then '{}'::text[] else old.tags end, new.tags);
  return null;
end $$;

create trigger contact_domain_events_insert after insert on public.contacts
  for each row when (cardinality(new.tags) > 0) execute function app.contact_domain_events();
create trigger contact_domain_events_update after update of tags on public.contacts
  for each row when (new.tags is distinct from old.tags) execute function app.contact_domain_events();

create or replace function app.message_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_domain_event(new.organization_id, 'message.received',
    (select c.contact_id from public.conversations c where c.id = new.conversation_id),
    null, new.conversation_id, new.id, p_data => jsonb_build_object('channel_session_id', new.channel_session_id));
  return null;
end $$;

create trigger message_domain_events after insert on public.messages
  for each row when (new.direction = 'in') execute function app.message_domain_events();

create or replace function app.conversation_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_domain_event(new.organization_id, 'conversation.resolved', new.contact_id, null, new.id,
    p_data => jsonb_build_object('channel_session_id', new.channel_session_id));
  return null;
end $$;

create trigger conversation_domain_events after update of status on public.conversations
  for each row when (new.status = 'resolved' and old.status is distinct from 'resolved')
  execute function app.conversation_domain_events();

create or replace function app.capture_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_domain_event(new.organization_id, 'capture.received', new.contact_id, new.lead_id, null, null, new.id,
    jsonb_build_object('source_id', new.source_id, 'is_test', new.is_test,
                       'contact_created', new.contact_created, 'lead_created', new.lead_created));
  return null;
end $$;

create trigger capture_domain_events after update of status on public.webhook_lead_captures
  for each row when (new.status = 'processado' and old.status is distinct from 'processado')
  execute function app.capture_domain_events();

-- -----------------------------------------------------------------------------
-- Varredura dos gatilhos de tempo (worker, a cada 5 min). Cada alvo dispara uma vez
-- por "parada": a dedupe_key leva o carimbo que reinicia a contagem.
-- -----------------------------------------------------------------------------

create or replace function app.automation_sweep(p_limit int default 500) returns int
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  t record;
  n int := 0;
  hrs numeric;
  tz text;
  local_now timestamp;
  field text;
  offs int;
  at_hour int;
begin
  for r in select * from public.automation_rules
            where status = 'ativa' and trigger in ('lead.idle', 'date.reached', 'conversation.no_reply') loop
    select o.timezone into tz from public.organizations o where o.id = r.organization_id;
    local_now := now() at time zone coalesce(tz, 'America/Sao_Paulo');

    if r.trigger = 'lead.idle' then
      hrs := greatest(coalesce((r.trigger_params ->> 'hours')::numeric, 24), 0.01);
      for t in select l.id, l.contact_id, l.stage_id, l.stage_changed_at from public.leads l
                where l.organization_id = r.organization_id and l.status = 'open'
                  and l.stage_changed_at < now() - make_interval(secs => hrs * 3600)
                  and (r.trigger_params ->> 'stage_id' is null or l.stage_id = (r.trigger_params ->> 'stage_id')::uuid)
                  and (r.trigger_params ->> 'pipeline_id' is null or l.pipeline_id = (r.trigger_params ->> 'pipeline_id')::uuid)
                  and not exists (select 1 from public.domain_events e
                                   where e.organization_id = r.organization_id
                                     and e.dedupe_key = 'idle:' || r.id || ':' || l.id || ':' || extract(epoch from l.stage_changed_at)::text)
                order by l.stage_changed_at limit p_limit loop
        if app.emit_domain_event(r.organization_id, 'lead.idle', t.contact_id, t.id,
             p_data => jsonb_build_object('stage_id', t.stage_id, 'hours', hrs), p_rule => r.id,
             p_dedupe => 'idle:' || r.id || ':' || t.id || ':' || extract(epoch from t.stage_changed_at)::text) is not null then
          n := n + 1;
        end if;
      end loop;

    elsif r.trigger = 'conversation.no_reply' then
      hrs := greatest(coalesce((r.trigger_params ->> 'hours')::numeric, 1), 0.01);
      for t in select c.id, c.contact_id, c.last_inbound_at from public.conversations c
                where c.organization_id = r.organization_id and c.status in ('open', 'pending')
                  and c.last_message_direction = 'in' and c.last_inbound_at < now() - make_interval(secs => hrs * 3600)
                  and not exists (select 1 from public.domain_events e
                                   where e.organization_id = r.organization_id
                                     and e.dedupe_key = 'noreply:' || r.id || ':' || c.id || ':' || extract(epoch from c.last_inbound_at)::text)
                order by c.last_inbound_at limit p_limit loop
        if app.emit_domain_event(r.organization_id, 'conversation.no_reply', t.contact_id, null, t.id,
             p_data => jsonb_build_object('hours', hrs), p_rule => r.id,
             p_dedupe => 'noreply:' || r.id || ':' || t.id || ':' || extract(epoch from t.last_inbound_at)::text) is not null then
          n := n + 1;
        end if;
      end loop;

    else -- date.reached: data do contato/lead + deslocamento em dias, a partir da hora escolhida (fuso da org)
      field := coalesce(r.trigger_params ->> 'field', 'contact.birth_date');
      offs := coalesce((r.trigger_params ->> 'offset_days')::int, 0);
      at_hour := coalesce((r.trigger_params ->> 'hour')::int, 9);
      continue when extract(hour from local_now) < at_hour;
      for t in
        select x.contact_id, x.lead_id, x.d from (
          select c.id as contact_id, null::uuid as lead_id,
                 case when field = 'contact.birth_date' then c.birth_date
                      when field like 'contact.custom.%' then
                        case when (c.custom_fields ->> substr(field, 16)) ~ '^\d{4}-\d{2}-\d{2}$'
                             then (c.custom_fields ->> substr(field, 16))::date end end as d
            from public.contacts c
           where field like 'contact.%' and c.organization_id = r.organization_id
             and c.merged_into is null and c.anonymized_at is null
          union all
          select l.contact_id, l.id, case when field = 'lead.expected_close_at' then l.expected_close_at
                      when field like 'lead.custom.%' then
                        case when (l.custom_fields ->> substr(field, 13)) ~ '^\d{4}-\d{2}-\d{2}$'
                             then (l.custom_fields ->> substr(field, 13))::date end end
            from public.leads l
           where field like 'lead.%' and l.organization_id = r.organization_id and l.status = 'open'
        ) x
        where x.d is not null
          and (case when field = 'contact.birth_date'
                    -- Aniversário: dia e mês (29/02 cai em 28/02 nos anos comuns).
                    then to_char(local_now::date - offs, 'MM-DD') = case
                           when to_char(x.d, 'MM-DD') = '02-29'
                                and extract(day from (date_trunc('year', local_now) + interval '2 months' - interval '1 day')) = 28
                           then '02-28' else to_char(x.d, 'MM-DD') end
                    else x.d + offs = local_now::date end)
        limit p_limit
      loop
        if app.emit_domain_event(r.organization_id, 'date.reached', t.contact_id, t.lead_id,
             p_data => jsonb_build_object('field', field, 'date', t.d), p_rule => r.id,
             p_dedupe => 'date:' || r.id || ':' || coalesce(t.lead_id, t.contact_id) || ':' || to_char(local_now::date, 'YYYY-MM-DD')) is not null then
          n := n + 1;
        end if;
      end loop;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function app.automation_sweep(int) from public;
grant execute on function app.automation_sweep(int) to service_role;

-- Tempo real: listas de regras e atividade recarregam sozinhas.
create trigger signal_automation_rule after insert or update or delete on public.automation_rules
  for each row execute function app.signal_row('automation');
create trigger signal_automation_run after insert or update on public.automation_runs
  for each row execute function app.signal_row('automation');

-- -----------------------------------------------------------------------------
-- RLS + grants (gerente para cima; eventos só o servidor)
-- -----------------------------------------------------------------------------

alter table public.automation_rules enable row level security;
alter table public.domain_events enable row level security;
alter table public.automation_runs enable row level security;
alter table public.automation_run_steps enable row level security;
grant all on public.automation_rules, public.domain_events, public.automation_runs, public.automation_run_steps
  to service_role;

grant select (id, organization_id, name, description, trigger, trigger_params, conditions, actions, status,
              max_per_contact, window_hours, channel_session_id, consecutive_failures, last_error, reviewed_by,
              reviewed_at, created_by, created_at, updated_at)
  on public.automation_rules to authenticated;
grant insert (organization_id, name, description, trigger, trigger_params, conditions, actions, max_per_contact,
              window_hours, channel_session_id, created_by)
  on public.automation_rules to authenticated;
grant update (name, description, trigger, trigger_params, conditions, actions, status, max_per_contact, window_hours,
              channel_session_id)
  on public.automation_rules to authenticated;
grant delete on public.automation_rules to authenticated;

create policy automation_rules_select on public.automation_rules for select to authenticated
  using (app.has_role(organization_id, 'manager'));
-- Regra nova sempre nasce pausada (a coluna status nem é gravável no insert).
create policy automation_rules_insert on public.automation_rules for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and status = 'pausada');
create policy automation_rules_update on public.automation_rules for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy automation_rules_delete on public.automation_rules for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

grant select on public.automation_runs, public.automation_run_steps to authenticated;
create policy automation_runs_select on public.automation_runs for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy automation_run_steps_select on public.automation_run_steps for select to authenticated
  using (app.has_role(organization_id, 'manager'));

-- -----------------------------------------------------------------------------
-- Plano de tarefas da etapa disparado pela IA ou por automação: `created_by` é FK de
-- auth.users, então só recebe o ator quando ele é uma pessoa (o ator fica na auditoria).
-- -----------------------------------------------------------------------------

create or replace function app.actor_user_id_now() returns uuid
language sql stable set search_path = '' as $$
  select case when coalesce(nullif(current_setting('app.actor_kind', true), ''), 'user') = 'user'
              then app.actor_id_now() end
$$;

create or replace function app.apply_stage_task_plans(p_lead public.leads) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.tasks (organization_id, title, description, due_at, priority, lead_id, contact_id,
                            assignee_user_id, stage_task_plan_id, created_by)
  select p.organization_id, p.title, p.description,
         date_trunc('day', now()) + make_interval(days => p.due_in_days) + interval '18 hours',
         p.priority, p_lead.id, p_lead.contact_id, p_lead.owner_user_id, p.id, app.actor_user_id_now()
    from public.stage_task_plans p
   where p.stage_id = p_lead.stage_id and p.organization_id = p_lead.organization_id and p.active
     and not exists (select 1 from public.tasks t
                      where t.lead_id = p_lead.id and t.stage_task_plan_id = p.id and t.status = 'open');
end $$;
