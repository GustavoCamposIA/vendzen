-- =============================================================================
-- Fase 10b · Follow-up (ADR 0036)
-- Fluxos de mensagens de retomada para quem já falou com a empresa e parou de responder.
-- O banco inscreve (sweep do silêncio, entrada na etapa, RPC da conversa) e para sozinho
-- (resposta, equipe escrevendo, STOP, lead ganho/perdido); o worker envia cada passo
-- (job `followup.step`). Trigger nunca faz HTTP.
-- Compatível com o código anterior: tabelas novas, coluna nova com padrão e gatilhos novos.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Tabelas
-- -----------------------------------------------------------------------------

create table public.followup_flows (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  status text not null default 'pausado' check (status in ('pausado', 'ativo', 'pausado_por_erro')),
  entry_kind text not null check (entry_kind in ('silencio', 'etapa', 'manual')),
  entry_params jsonb not null default '{}' check (jsonb_typeof(entry_params) = 'object'),
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 5),
  smart_time boolean not null default false,
  end_action jsonb not null default '{"type":"nada"}' check (jsonb_typeof(end_action) = 'object'),
  consecutive_failures int not null default 0,
  last_error text check (char_length(last_error) <= 500),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create index followup_flows_active on public.followup_flows (organization_id, entry_kind) where status = 'ativo';

create table public.followup_enrollments (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  flow_id uuid not null,
  contact_id uuid not null,
  conversation_id uuid not null,
  lead_id uuid,
  status text not null default 'ativo' check (status in ('ativo', 'respondeu', 'concluido', 'parado')),
  -- Índice (0..4) do próximo passo a enviar; igual ao total de passos quando acabou.
  current_step int not null default 0 check (current_step between 0 and 5),
  next_at timestamptz,
  stop_reason text check (char_length(stop_reason) <= 500),
  enrolled_by_kind public.actor_kind not null default 'system',
  enrolled_by_id uuid,
  last_sent_at timestamptz,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, flow_id) references public.followup_flows (organization_id, id) on delete cascade,
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete set null (lead_id)
);
-- Um follow-up por contato por vez.
create unique index followup_enrollments_one_active on public.followup_enrollments (organization_id, contact_id) where status = 'ativo';
create index on public.followup_enrollments (organization_id, flow_id, status);
create index on public.followup_enrollments (organization_id, conversation_id) where status = 'ativo';
create index on public.followup_enrollments (organization_id, contact_id, flow_id, started_at desc);

create table public.followup_steps_sent (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  enrollment_id uuid not null,
  step int not null check (step between 0 and 4),
  status text not null check (status in ('enviado', 'pulado', 'erro')),
  reason text check (char_length(reason) <= 500),
  message_id uuid,
  ai_run_id uuid,
  created_at timestamptz not null default now(),
  unique (enrollment_id, step),
  foreign key (organization_id, enrollment_id) references public.followup_enrollments (organization_id, id) on delete cascade
);
create index on public.followup_steps_sent (organization_id, enrollment_id);

-- O passo escrito pela IA aparece em Execuções com o selo "Follow-up".
alter table public.ai_agent_runs add column kind text not null default 'turno' check (kind in ('turno', 'follow_up'));

-- -----------------------------------------------------------------------------
-- Gravação: updated_at, auditoria, revisão ao ativar
-- -----------------------------------------------------------------------------

create trigger touch_updated_at before update on public.followup_flows
  for each row execute function app.touch_updated_at();
create trigger touch_updated_at before update on public.followup_enrollments
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.followup_flows
  for each row execute function app.audit_row();
create trigger audit_row after insert or update or delete on public.followup_enrollments
  for each row execute function app.audit_row();

create or replace function app.followup_flow_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'ativo' and (tg_op = 'INSERT' or old.status is distinct from 'ativo') then
    new.reviewed_by := coalesce(auth.uid(), new.reviewed_by);
    new.reviewed_at := now();
    new.consecutive_failures := 0;
    new.last_error := null;
  end if;
  return new;
end $$;
create trigger followup_flow_before_write before insert or update of status on public.followup_flows
  for each row execute function app.followup_flow_before_write();

create trigger signal_followup_flow after insert or update or delete on public.followup_flows
  for each row execute function app.signal_row('followup');

-- -----------------------------------------------------------------------------
-- Inscrever
-- -----------------------------------------------------------------------------

-- Por que este contato não pode entrar no fluxo agora (null = pode).
create or replace function app.followup_block_reason(p_org uuid, p_flow uuid, p_conversation uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  f record;
  c record;
begin
  select id, status into f from public.followup_flows where organization_id = p_org and id = p_flow;
  if f.id is null then
    return 'Fluxo não encontrado.';
  end if;
  if f.status <> 'ativo' then
    return 'O fluxo não está ativo.';
  end if;
  select cv.id, cv.contact_id, cv.last_inbound_at, ct.anonymized_at, ct.blocked_at
    into c
    from public.conversations cv join public.contacts ct on ct.id = cv.contact_id and ct.organization_id = cv.organization_id
   where cv.organization_id = p_org and cv.id = p_conversation;
  if c.id is null then
    return 'Conversa não encontrada.';
  end if;
  if c.last_inbound_at is null then
    return 'O contato nunca escreveu para este número: o follow-up é só para quem já falou com a empresa.';
  end if;
  if c.anonymized_at is not null then
    return 'O contato foi anonimizado.';
  end if;
  if c.blocked_at is not null then
    return 'O contato está bloqueado.';
  end if;
  if exists (select 1 from public.opt_outs o
              where o.organization_id = p_org and o.contact_id = c.contact_id and o.revoked_at is null) then
    return 'O contato pediu para não receber mensagens (STOP).';
  end if;
  if exists (select 1 from public.followup_enrollments e
              where e.organization_id = p_org and e.contact_id = c.contact_id and e.status = 'ativo') then
    return 'O contato já está em um follow-up.';
  end if;
  if exists (select 1 from public.followup_enrollments e
              where e.organization_id = p_org and e.contact_id = c.contact_id and e.flow_id = p_flow
                and e.started_at > now() - interval '30 days') then
    return 'O contato passou por este fluxo há menos de 30 dias.';
  end if;
  return null;
end $$;

-- Inscreve (null quando não pode). O primeiro passo sai depois da espera dele; o worker
-- refina a data (horário inteligente, janela) quando o job roda.
create or replace function app.followup_enroll(p_org uuid, p_flow uuid, p_conversation uuid, p_lead uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid;
  v_lead uuid := p_lead;
  v_wait int;
  v_id uuid;
begin
  if app.followup_block_reason(p_org, p_flow, p_conversation) is not null then
    return null;
  end if;
  select contact_id into v_contact from public.conversations where organization_id = p_org and id = p_conversation;
  select coalesce((steps -> 0 ->> 'wait_hours')::int, 0) into v_wait
    from public.followup_flows where organization_id = p_org and id = p_flow;
  if v_lead is null then
    select l.id into v_lead from public.leads l
     where l.organization_id = p_org and l.contact_id = v_contact and l.status = 'open'
     order by l.updated_at desc limit 1;
  end if;
  insert into public.followup_enrollments (organization_id, flow_id, contact_id, conversation_id, lead_id, next_at,
                                           enrolled_by_kind, enrolled_by_id)
  values (p_org, p_flow, v_contact, p_conversation, v_lead, now() + make_interval(hours => v_wait),
          app.actor_kind_now(), app.actor_id_now())
  on conflict (organization_id, contact_id) where status = 'ativo' do nothing
  returning id into v_id;
  return v_id;
end $$;

-- Para as inscrições ativas que casam (contato, conversa ou lead) com o status e o motivo.
create or replace function app.followup_stop(p_org uuid, p_status text, p_reason text,
                                             p_contact uuid default null, p_conversation uuid default null,
                                             p_lead uuid default null, p_only_silence boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  update public.followup_enrollments e
     set status = p_status, stop_reason = left(p_reason, 500), next_at = null
   where e.organization_id = p_org and e.status = 'ativo'
     and (p_contact is null or e.contact_id = p_contact)
     and (p_conversation is null or e.conversation_id = p_conversation)
     and (p_lead is null or e.lead_id = p_lead)
     and (not p_only_silence or exists (select 1 from public.followup_flows f
                                         where f.id = e.flow_id and f.entry_kind = 'silencio'));
  get diagnostics n = row_count;
  return n;
end $$;

-- -----------------------------------------------------------------------------
-- Efeitos de cada mudança da inscrição: job do passo, linha do tempo, gatilhos, aviso
-- -----------------------------------------------------------------------------

create or replace function app.followup_enrollment_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'ativo' and (tg_op = 'INSERT' or old.status = 'ativo') then
    new.finished_at := coalesce(new.finished_at, now());
    new.next_at := null;
  end if;
  return new;
end $$;
create trigger followup_enrollment_before_write before insert or update of status on public.followup_enrollments
  for each row execute function app.followup_enrollment_before_write();

create or replace function app.followup_enrollment_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_flow text;
  v_kind text;
  v_payload jsonb;
  v_conv record;
  v_contact text;
  v_target uuid;
  v_erasing boolean := coalesce(current_setting('app.lgpd_erasure', true), '') = 'on';
begin
  perform app.emit_signal(new.organization_id, 'conversation', new.conversation_id);
  perform app.emit_signal(new.organization_id, 'followup', new.flow_id);

  -- Passo a enviar (um job por inscrição e passo).
  if new.status = 'ativo' and (tg_op = 'INSERT' or new.current_step is distinct from old.current_step) then
    perform app.enqueue_job(new.organization_id, 'followup.step',
                            jsonb_build_object('enrollment_id', new.id, 'step', new.current_step),
                            'followup.step:' || new.id || ':' || new.current_step, coalesce(new.next_at, now()));
  end if;

  if v_erasing then
    return null;
  end if;

  select name into v_flow from public.followup_flows where id = new.flow_id;
  v_payload := jsonb_build_object('flow_id', new.flow_id, 'flow', v_flow, 'enrollment_id', new.id);

  if tg_op = 'INSERT' then
    v_kind := case when new.status = 'ativo' then 'followup_started' end;
  elsif new.status is distinct from old.status and old.status = 'ativo' then
    v_kind := case new.status when 'respondeu' then 'followup_replied' when 'concluido' then 'followup_finished'
                              else 'followup_stopped' end;
    -- O motivo vai em "note": a LGPD apaga essa chave do payload.
    if new.status = 'parado' then
      v_payload := v_payload || jsonb_build_object('note', new.stop_reason);
    end if;
  end if;
  if v_kind is null then
    return null;
  end if;

  if new.lead_id is not null then
    insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
    values (new.organization_id, new.lead_id, v_kind, app.actor_kind_now(), app.actor_id_now(), v_payload);
  end if;

  if v_kind in ('followup_replied', 'followup_finished') then
    perform app.emit_domain_event(new.organization_id, case v_kind when 'followup_replied' then 'followup.replied' else 'followup.finished' end,
                                  new.contact_id, new.lead_id, new.conversation_id, null, null,
                                  jsonb_build_object('flow_id', new.flow_id), null,
                                  (case v_kind when 'followup_replied' then 'followup.replied:' else 'followup.finished:' end) || new.id);
  end if;

  -- Respondeu: avisa quem atende. Conversa da IA continua com a IA (o aviso só vem se ela passar
  -- para humano); sem responsável, o dono do contato.
  if v_kind = 'followup_replied' then
    select cv.assignee_kind, cv.assignee_user_id, ct.owner_user_id, ct.name
      into v_conv
      from public.conversations cv join public.contacts ct on ct.id = cv.contact_id
     where cv.organization_id = new.organization_id and cv.id = new.conversation_id;
    v_target := case when v_conv.assignee_kind = 'user' then v_conv.assignee_user_id
                     when v_conv.assignee_kind is null then v_conv.owner_user_id end;
    v_contact := app.first_name(v_conv.name);
    if v_target is not null then
      perform app.notify(new.organization_id, v_target, 'followup',
                         left(v_contact || ' respondeu ao follow-up "' || coalesce(v_flow, '') || '"', 200), '',
                         'conversation', new.conversation_id, new.contact_id, 'followup:' || new.id);
    end if;
  end if;
  return null;
end $$;
create trigger followup_enrollment_after_write after insert or update on public.followup_enrollments
  for each row execute function app.followup_enrollment_after_write();

-- Passo enviado entra na linha do tempo do lead.
create or replace function app.followup_step_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  e record;
begin
  if new.status <> 'enviado' then
    return null;
  end if;
  select en.lead_id, en.flow_id, f.name into e
    from public.followup_enrollments en join public.followup_flows f on f.id = en.flow_id
   where en.id = new.enrollment_id;
  if e.lead_id is not null then
    insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
    values (new.organization_id, e.lead_id, 'followup_step_sent', app.actor_kind_now(), app.actor_id_now(),
            jsonb_build_object('flow_id', e.flow_id, 'flow', e.name, 'step', new.step + 1));
  end if;
  return null;
end $$;
create trigger followup_step_activity after insert on public.followup_steps_sent
  for each row execute function app.followup_step_activity();

-- -----------------------------------------------------------------------------
-- Para sozinho (no mesmo commit do que aconteceu)
-- -----------------------------------------------------------------------------

-- Cliente respondeu (qualquer mensagem) ou a equipe escreveu na conversa (só fluxos de silêncio).
create or replace function app.followup_on_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid;
begin
  if new.direction = 'in' then
    select contact_id into v_contact from public.conversations where organization_id = new.organization_id and id = new.conversation_id;
    perform app.followup_stop(new.organization_id, 'respondeu', 'O cliente respondeu.', v_contact);
  elsif new.sent_via = 'user' then
    perform app.followup_stop(new.organization_id, 'parado', 'A equipe escreveu na conversa.', null, new.conversation_id, null, true);
  end if;
  return null;
end $$;
create trigger followup_on_message after insert on public.messages
  for each row when (new.direction = 'in' or new.sent_via = 'user')
  execute function app.followup_on_message();

-- STOP.
create or replace function app.followup_on_opt_out() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.contact_id is not null and new.revoked_at is null then
    perform app.followup_stop(new.organization_id, 'parado', 'O contato pediu para não receber mensagens (STOP).', new.contact_id);
  end if;
  return null;
end $$;
create trigger followup_on_opt_out after insert on public.opt_outs
  for each row execute function app.followup_on_opt_out();

-- Contato bloqueado ou anonimizado.
create or replace function app.followup_on_contact() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.blocked_at is not null and old.blocked_at is null then
    perform app.followup_stop(new.organization_id, 'parado', 'O contato foi bloqueado.', new.id);
  elsif new.anonymized_at is not null and old.anonymized_at is null then
    perform app.followup_stop(new.organization_id, 'parado', 'O contato foi anonimizado.', new.id);
  end if;
  return null;
end $$;
create trigger followup_on_contact after update of blocked_at, anonymized_at on public.contacts
  for each row execute function app.followup_on_contact();

-- Lead: ganho/perdido para; saiu da etapa para (fluxos de etapa com "parar se sair"); entrou
-- numa etapa inscreve nos fluxos ativos daquela etapa.
create or replace function app.followup_on_lead() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  f record;
  v_conv uuid;
begin
  if tg_op = 'UPDATE' and new.status <> 'open' and old.status = 'open' then
    perform app.followup_stop(new.organization_id, 'parado',
                              case new.status when 'won' then 'O lead foi ganho.' else 'O lead foi perdido.' end,
                              null, null, new.id);
    return null;
  end if;
  if tg_op = 'UPDATE' and new.stage_id is not distinct from old.stage_id then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    update public.followup_enrollments e
       set status = 'parado', stop_reason = 'O lead saiu da etapa.'
      from public.followup_flows fl
     where e.organization_id = new.organization_id and e.lead_id = new.id and e.status = 'ativo'
       and fl.id = e.flow_id and fl.entry_kind = 'etapa'
       and coalesce((fl.entry_params ->> 'stop_on_leave')::boolean, true)
       and (fl.entry_params ->> 'stage_id')::uuid is distinct from new.stage_id;
  end if;
  if new.status <> 'open' or new.contact_id is null then
    return null;
  end if;
  for f in select fl.id from public.followup_flows fl
            where fl.organization_id = new.organization_id and fl.status = 'ativo' and fl.entry_kind = 'etapa'
              and (fl.entry_params ->> 'stage_id')::uuid = new.stage_id
            order by fl.created_at loop
    select cv.id into v_conv from public.conversations cv
     where cv.organization_id = new.organization_id and cv.contact_id = new.contact_id and cv.last_inbound_at is not null
     order by cv.last_message_at desc nulls last limit 1;
    exit when v_conv is null;
    exit when app.followup_enroll(new.organization_id, f.id, v_conv, new.id) is not null;
  end loop;
  return null;
end $$;
create trigger followup_on_lead after insert or update of stage_id, status on public.leads
  for each row execute function app.followup_on_lead();

-- Fluxo deixou de estar ativo: as inscrições dele param.
create or replace function app.followup_on_flow_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'ativo' and new.status <> 'ativo' then
    update public.followup_enrollments set status = 'parado',
           stop_reason = case new.status when 'pausado_por_erro' then 'O fluxo foi pausado por erros.' else 'O fluxo foi pausado.' end
     where organization_id = new.organization_id and flow_id = new.id and status = 'ativo';
  end if;
  return null;
end $$;
create trigger followup_on_flow_status after update of status on public.followup_flows
  for each row execute function app.followup_on_flow_status();

-- -----------------------------------------------------------------------------
-- Silêncio do cliente: varredura (job followup.sweep a cada 5 min)
-- -----------------------------------------------------------------------------

create or replace function app.followup_sweep(p_limit int default 500) returns int
language plpgsql security definer set search_path = '' as $$
declare
  f record;
  c record;
  v_hours int;
  v_agent uuid;
  v_pipeline uuid;
  v_stage uuid;
  n int := 0;
begin
  for f in select fl.id, fl.organization_id, fl.entry_params from public.followup_flows fl
            where fl.status = 'ativo' and fl.entry_kind = 'silencio' loop
    v_hours := greatest(coalesce((f.entry_params ->> 'hours')::int, 24), 1);
    v_agent := nullif(f.entry_params ->> 'agent_id', '')::uuid;
    v_pipeline := nullif(f.entry_params ->> 'pipeline_id', '')::uuid;
    v_stage := nullif(f.entry_params ->> 'stage_id', '')::uuid;
    for c in
      select cv.id, cv.contact_id,
             (select l.id from public.leads l
               where l.organization_id = cv.organization_id and l.contact_id = cv.contact_id and l.status = 'open'
                 and (v_pipeline is null or l.pipeline_id = v_pipeline) and (v_stage is null or l.stage_id = v_stage)
               order by l.updated_at desc limit 1) as lead_id
        from public.conversations cv
        join public.contacts ct on ct.id = cv.contact_id and ct.organization_id = cv.organization_id
       where cv.organization_id = f.organization_id
         and cv.status in ('open', 'pending')
         and cv.last_inbound_at is not null
         and cv.last_message_direction = 'out'
         and cv.last_message_at <= now() - make_interval(hours => v_hours)
         -- Conversa esquecida há muito tempo não é retomada de surpresa.
         and cv.last_message_at > now() - make_interval(hours => v_hours) - interval '7 days'
         and (v_agent is null or (cv.assignee_kind = 'ai_agent' and cv.assignee_agent_id = v_agent))
         and ct.anonymized_at is null and ct.blocked_at is null
         and not exists (select 1 from public.followup_enrollments e
                          where e.organization_id = cv.organization_id and e.contact_id = cv.contact_id
                            and (e.status = 'ativo' or (e.flow_id = f.id and e.started_at > cv.last_inbound_at)))
       order by cv.last_message_at
       limit p_limit
    loop
      if (v_pipeline is not null or v_stage is not null) and c.lead_id is null then
        continue;
      end if;
      if app.followup_enroll(f.organization_id, f.id, c.id, c.lead_id) is not null then
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;

-- -----------------------------------------------------------------------------
-- Gatilhos novos das automações
-- -----------------------------------------------------------------------------

alter table public.automation_rules drop constraint automation_rules_trigger_check;
alter table public.automation_rules add constraint automation_rules_trigger_check check (trigger in (
  'lead.created', 'lead.stage_changed', 'lead.won', 'lead.lost', 'lead.tag_added', 'lead.tag_removed',
  'contact.tag_added', 'contact.tag_removed', 'message.received', 'conversation.resolved', 'capture.received',
  'lead.idle', 'date.reached', 'conversation.no_reply',
  'booking.scheduled', 'booking.cancelled', 'booking.no_show',
  'followup.replied', 'followup.finished'));

-- -----------------------------------------------------------------------------
-- Inscrever e parar pela conversa (atendente que vê a conversa)
-- -----------------------------------------------------------------------------

create or replace function public.start_followup(p_flow uuid, p_conversation uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  cv record;
  v_kind text;
  v_reason text;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória.' using errcode = '42501';
  end if;
  select c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id into cv
    from public.conversations c where c.id = p_conversation;
  if cv.organization_id is null or not app.has_role(cv.organization_id, 'agent')
     or not app.conversation_visible_v2(cv.organization_id, cv.assignee_kind, cv.assignee_user_id, cv.contact_id, cv.sector_id) then
    raise exception 'Conversa não encontrada.' using errcode = 'P0002';
  end if;
  select entry_kind into v_kind from public.followup_flows where organization_id = cv.organization_id and id = p_flow;
  if v_kind is null then
    raise exception 'Fluxo não encontrado.' using errcode = 'P0002';
  end if;
  if v_kind <> 'manual' then
    raise exception 'Só fluxos manuais são iniciados pela conversa.' using errcode = 'P0001', hint = 'followup_blocked';
  end if;
  v_reason := app.followup_block_reason(cv.organization_id, p_flow, p_conversation);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = 'P0001', hint = 'followup_blocked';
  end if;
  v_id := app.followup_enroll(cv.organization_id, p_flow, p_conversation);
  if v_id is null then
    raise exception 'O contato já está em um follow-up.' using errcode = 'P0001', hint = 'followup_blocked';
  end if;
  return v_id;
end $$;

create or replace function public.stop_followup(p_enrollment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  e record;
begin
  if auth.uid() is null then
    raise exception 'Sessão obrigatória.' using errcode = '42501';
  end if;
  select en.organization_id, en.status, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id into e
    from public.followup_enrollments en
    join public.conversations c on c.id = en.conversation_id and c.organization_id = en.organization_id
   where en.id = p_enrollment;
  if e.organization_id is null or not app.has_role(e.organization_id, 'agent')
     or not app.conversation_visible_v2(e.organization_id, e.assignee_kind, e.assignee_user_id, e.contact_id, e.sector_id) then
    raise exception 'Follow-up não encontrado.' using errcode = 'P0002';
  end if;
  if e.status <> 'ativo' then
    return;
  end if;
  update public.followup_enrollments set status = 'parado', stop_reason = 'Parado pela equipe.'
   where organization_id = e.organization_id and id = p_enrollment and status = 'ativo';
end $$;

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.followup_flows enable row level security;
alter table public.followup_enrollments enable row level security;
alter table public.followup_steps_sent enable row level security;
grant all on public.followup_flows, public.followup_enrollments, public.followup_steps_sent to service_role;

-- Fluxos: o atendente lê (para inscrever nos manuais); só o gerente cria e muda. Nasce pausado.
grant select on public.followup_flows to authenticated;
grant insert (organization_id, name, description, entry_kind, entry_params, steps, smart_time, end_action, created_by)
  on public.followup_flows to authenticated;
grant update (name, description, status, entry_kind, entry_params, steps, smart_time, end_action)
  on public.followup_flows to authenticated;
grant delete on public.followup_flows to authenticated;
create policy followup_flows_select on public.followup_flows for select to authenticated
  using (app.has_role(organization_id, 'agent'));
create policy followup_flows_insert on public.followup_flows for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and status = 'pausado');
create policy followup_flows_update on public.followup_flows for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy followup_flows_delete on public.followup_flows for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Inscrições e recibos: leitura de quem vê a conversa; gravação só pelas RPCs, triggers e worker.
grant select on public.followup_enrollments, public.followup_steps_sent to authenticated;
create policy followup_enrollments_select on public.followup_enrollments for select to authenticated
  using (app.has_role(organization_id, 'agent') and exists (
    select 1 from public.conversations c
     where c.organization_id = followup_enrollments.organization_id and c.id = followup_enrollments.conversation_id
       and app.conversation_visible_v2(c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id)));
create policy followup_steps_sent_select on public.followup_steps_sent for select to authenticated
  using (exists (select 1 from public.followup_enrollments e
                  where e.organization_id = followup_steps_sent.organization_id and e.id = followup_steps_sent.enrollment_id));

revoke execute on function app.followup_block_reason(uuid, uuid, uuid) from public;
revoke execute on function app.followup_enroll(uuid, uuid, uuid, uuid) from public;
revoke execute on function app.followup_stop(uuid, text, text, uuid, uuid, uuid, boolean) from public;
revoke execute on function app.followup_sweep(int) from public;
revoke execute on function public.start_followup(uuid, uuid) from public, anon;
revoke execute on function public.stop_followup(uuid) from public, anon;
grant execute on function app.followup_block_reason(uuid, uuid, uuid) to service_role;
grant execute on function app.followup_enroll(uuid, uuid, uuid, uuid) to service_role;
grant execute on function app.followup_stop(uuid, text, text, uuid, uuid, uuid, boolean) to service_role;
grant execute on function app.followup_sweep(int) to service_role;
grant execute on function public.start_followup(uuid, uuid) to authenticated, service_role;
grant execute on function public.stop_followup(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- LGPD: inscrições do titular param e perdem o motivo (pode ter texto da IA).
-- -----------------------------------------------------------------------------

alter function app.erase_contact(uuid, uuid) rename to erase_contact_avisos;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  update public.followup_enrollments e
     set status = case when e.status = 'ativo' then 'parado' else e.status end,
         stop_reason = case when e.stop_reason is not null or e.status = 'ativo' then '[apagado – LGPD]' end
   where e.organization_id = p_org
     and e.contact_id in (select c.id from public.contacts c
                           where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact));
  get diagnostics n = row_count;
  update public.followup_steps_sent s set reason = null
   where s.organization_id = p_org and s.reason is not null
     and s.enrollment_id in (select e.id from public.followup_enrollments e
                              where e.organization_id = p_org
                                and e.contact_id in (select c.id from public.contacts c
                                                      where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact)));
  receipt := app.erase_contact_avisos(p_org, p_contact);
  return receipt || jsonb_build_object('follow_ups', n);
end $$;

revoke execute on function app.erase_contact_avisos(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
