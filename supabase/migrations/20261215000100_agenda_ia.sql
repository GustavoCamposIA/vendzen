-- =============================================================================
-- Fase 8b · Agenda com o agente de IA, WhatsApp e automações (ADR 0033)
--
-- 1. A versão do agente escolhe o tipo de reunião que ele marca (fica imutável depois
--    de publicada, como o resto da versão).
-- 2. Avisos e lembretes no WhatsApp, ligados por tipo de reunião. Os lembretes são jobs
--    `booking.remind` com `run_at`, criados pelo mesmo trigger do `booking.sync`.
-- 3. Gatilhos de automação: reunião agendada, cancelada e não compareceu.
-- 4. A reunião entra na linha do tempo do lead.
--
-- Compatível com o código da 8a: só colunas novas com padrão, triggers novos e um
-- check ampliado.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tipo de reunião do agente
-- -----------------------------------------------------------------------------

alter table public.ai_agent_versions add column booking_event_type_id uuid;
alter table public.ai_agent_versions add constraint ai_agent_versions_booking_event_type_fkey
  foreign key (organization_id, booking_event_type_id) references public.booking_event_types (organization_id, id);
create index on public.ai_agent_versions (organization_id, booking_event_type_id) where booking_event_type_id is not null;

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
  if old.published_at is not null
     and (new.system_prompt, new.model, new.effort, new.tools, new.guardrails, new.agent_id, new.knowledge_source_ids,
          new.booking_event_type_id)
       is distinct from (old.system_prompt, old.model, old.effort, old.tools, old.guardrails, old.agent_id, old.knowledge_source_ids,
                         old.booking_event_type_id) then
    raise exception 'Versão já publicada não pode ser alterada: crie uma nova.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

grant insert (booking_event_type_id), update (booking_event_type_id) on public.ai_agent_versions to authenticated;

-- -----------------------------------------------------------------------------
-- 2. WhatsApp por tipo de reunião
-- -----------------------------------------------------------------------------

alter table public.booking_event_types
  add column whatsapp_notices boolean not null default true,
  add column remind_day_before boolean not null default true,
  add column remind_hour_before boolean not null default true;

grant insert (whatsapp_notices, remind_day_before, remind_hour_before),
      update (whatsapp_notices, remind_day_before, remind_hour_before)
  on public.booking_event_types to authenticated;

-- Além do `booking.sync`, agenda os lembretes (1 dia e 1 hora antes). A chave leva o
-- horário: remarcar cria lembretes novos e os antigos, ao rodar, veem que o horário mudou
-- e não mandam nada. Cancelada também não manda. Lembrete que já passou não nasce.
create or replace function app.booking_enqueue_sync() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  run_at_ timestamptz;
begin
  if new.ends_at < now() - interval '1 day' then
    return null;
  end if;
  if tg_op = 'INSERT' and new.status <> 'agendada' then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status = old.status and new.starts_at = old.starts_at and new.ends_at = old.ends_at then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status in ('nao_compareceu', 'realizada') then
    return null;
  end if;
  perform app.enqueue_job(new.organization_id, 'booking.sync', jsonb_build_object('booking_id', new.id),
                          'booking.sync:' || new.id || ':' || txid_current()::text);
  if new.status = 'agendada' then
    foreach k in array array['dia_antes', 'hora_antes'] loop
      run_at_ := new.starts_at - case k when 'dia_antes' then interval '1 day' else interval '1 hour' end;
      if run_at_ > now() + interval '5 minutes' then
        perform app.enqueue_job(new.organization_id, 'booking.remind',
                                jsonb_build_object('booking_id', new.id, 'kind', k, 'starts_at', new.starts_at),
                                'booking.remind:' || new.id || ':' || k || ':' || extract(epoch from new.starts_at)::bigint,
                                run_at_);
      end if;
    end loop;
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Gatilhos de automação
-- -----------------------------------------------------------------------------

alter table public.automation_rules drop constraint automation_rules_trigger_check;
alter table public.automation_rules add constraint automation_rules_trigger_check check (trigger in (
  'lead.created', 'lead.stage_changed', 'lead.won', 'lead.lost', 'lead.tag_added', 'lead.tag_removed',
  'contact.tag_added', 'contact.tag_removed', 'message.received', 'conversation.resolved', 'capture.received',
  'lead.idle', 'date.reached', 'conversation.no_reply',
  'booking.scheduled', 'booking.cancelled', 'booking.no_show'));

-- "Agendada" sai quando a reunião ganha contato (na hora, se o agente marcou; depois do
-- worker ligar ao CRM, se foi pela página), para a automação ter a quem mandar.
create or replace function app.booking_domain_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  d jsonb := jsonb_build_object('booking_id', new.id, 'event_type_id', new.event_type_id,
                                'starts_at', new.starts_at, 'source', new.source);
begin
  if new.contact_id is not null and new.status = 'agendada'
     and (tg_op = 'INSERT' or old.contact_id is null) then
    perform app.emit_domain_event(new.organization_id, 'booking.scheduled', new.contact_id, new.lead_id,
                                  p_data => d, p_dedupe => 'booking.scheduled:' || new.id);
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'cancelada' then
      perform app.emit_domain_event(new.organization_id, 'booking.cancelled', new.contact_id, new.lead_id,
                                    p_data => d || jsonb_build_object('cancelled_by', new.cancelled_by),
                                    p_dedupe => 'booking.cancelled:' || new.id);
    elsif new.status = 'nao_compareceu' then
      perform app.emit_domain_event(new.organization_id, 'booking.no_show', new.contact_id, new.lead_id,
                                    p_data => d, p_dedupe => 'booking.no_show:' || new.id);
    end if;
  end if;
  return null;
end $$;

create trigger booking_domain_events after insert or update of status, contact_id on public.bookings
  for each row execute function app.booking_domain_events();

-- -----------------------------------------------------------------------------
-- 4. Linha do tempo do lead
-- -----------------------------------------------------------------------------

create or replace function app.booking_lead_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  p jsonb := jsonb_build_object('booking_id', new.id, 'title', new.title, 'starts_at', new.starts_at);
begin
  if new.lead_id is null then
    return null;
  end if;
  if tg_op = 'INSERT' or old.lead_id is distinct from new.lead_id then
    k := case new.status when 'agendada' then 'booking_scheduled' when 'cancelada' then 'booking_cancelled'
                         when 'nao_compareceu' then 'booking_no_show' else 'booking_done' end;
  elsif new.status is distinct from old.status then
    k := case new.status when 'cancelada' then 'booking_cancelled' when 'nao_compareceu' then 'booking_no_show'
                         when 'realizada' then 'booking_done' end;
  elsif new.starts_at is distinct from old.starts_at then
    k := 'booking_rescheduled';
  end if;
  if k is null then
    return null;
  end if;
  insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
  values (new.organization_id, new.lead_id, k, app.actor_kind_now(), app.actor_id_now(), p);
  return null;
end $$;

create trigger booking_lead_activity after insert or update of status, starts_at, lead_id on public.bookings
  for each row execute function app.booking_lead_activity();
