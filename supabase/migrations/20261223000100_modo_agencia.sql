-- =============================================================================
-- Fase 12a/12b · Modo agência: hub de modelos de agentes e agenda que se recupera (ADR 0043)
-- - ai_agents.template_key/template_version: de qual modelo o agente veio (só na criação).
-- - organizations.health_rules: piso de saúde no prompt (o instalador liga; desligar é da plataforma).
-- - agent_package_installs: registro das instalações de pacotes (respostas da clínica e ids criados).
-- - bookings.confirmed_at: confirmação de presença (equipe ou agente); remarcar limpa.
-- - follow-up com entrada 'agenda': falta ou cancelamento pelo cliente inscreve; reunião nova para.
-- Compatível com o código anterior: colunas novas com padrão, tabela nova, check ampliado, gatilhos novos.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Agente com rastro do modelo
-- -----------------------------------------------------------------------------

alter table public.ai_agents
  add column template_key text check (char_length(template_key) between 1 and 60),
  add column template_version int check (template_version between 1 and 10000),
  add constraint ai_agents_template_pair check ((template_key is null) = (template_version is null));

-- A chave nunca muda; a versão sobe quando a clínica traz as instruções novas do modelo.
grant insert (template_key, template_version), update (template_version) on public.ai_agents to authenticated;

-- -----------------------------------------------------------------------------
-- 2. Piso de saúde por empresa (sem grant de escrita para authenticated)
-- -----------------------------------------------------------------------------

alter table public.organizations add column health_rules boolean not null default false;

-- -----------------------------------------------------------------------------
-- 3. Instalações de pacotes
-- -----------------------------------------------------------------------------

create table public.agent_package_installs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  package_key text not null check (char_length(package_key) between 1 and 60),
  package_version int not null check (package_version between 1 and 10000),
  -- Respostas do questionário da clínica (dados da empresa, nunca de contato).
  answers jsonb not null default '{}' check (jsonb_typeof(answers) = 'object'),
  -- Ids do que foi criado (agentes, triagem, fonte, tipos, fluxos).
  result jsonb not null default '{}' check (jsonb_typeof(result) = 'object'),
  installed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create index on public.agent_package_installs (organization_id, created_at desc);

create trigger audit_row after insert on public.agent_package_installs
  for each row execute function app.audit_row();

alter table public.agent_package_installs enable row level security;
grant all on public.agent_package_installs to service_role;
grant select, insert (organization_id, package_key, package_version, answers, result, installed_by)
  on public.agent_package_installs to authenticated;
create policy agent_package_installs_select on public.agent_package_installs for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy agent_package_installs_insert on public.agent_package_installs for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and installed_by = auth.uid());

-- -----------------------------------------------------------------------------
-- 4. Confirmação de presença
-- -----------------------------------------------------------------------------

alter table public.bookings add column confirmed_at timestamptz;
grant update (confirmed_at) on public.bookings to authenticated;

create or replace function app.booking_confirmation_reset() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Remarcada: a confirmação do horário antigo não vale para o novo.
  if new.starts_at is distinct from old.starts_at then
    new.confirmed_at := null;
  end if;
  return new;
end $$;
create trigger booking_confirmation_reset before update of starts_at on public.bookings
  for each row execute function app.booking_confirmation_reset();

-- -----------------------------------------------------------------------------
-- 5. Follow-up com entrada 'agenda'
-- -----------------------------------------------------------------------------

alter table public.followup_flows drop constraint followup_flows_entry_kind_check;
alter table public.followup_flows
  add constraint followup_flows_entry_kind_check check (entry_kind in ('silencio', 'etapa', 'manual', 'agenda'));

-- Falta ou cancelamento pelo cliente → inscreve nos fluxos de agenda ativos que pedem esse evento.
-- Reunião nova (ou remarcada) do contato → para as inscrições de agenda dele.
create or replace function app.followup_on_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  f record;
  v_conv uuid;
  v_event text;
begin
  if new.contact_id is null then
    return null;
  end if;

  if new.status = 'agendada' and (tg_op = 'INSERT' or old.status <> 'agendada' or new.starts_at is distinct from old.starts_at) then
    update public.followup_enrollments e
       set status = 'parado', stop_reason = 'Marcou um novo horário.'
      from public.followup_flows fl
     where e.organization_id = new.organization_id and e.contact_id = new.contact_id and e.status = 'ativo'
       and fl.id = e.flow_id and fl.entry_kind = 'agenda';
    return null;
  end if;

  if tg_op <> 'UPDATE' or old.status <> 'agendada' then
    return null;
  end if;
  if new.status = 'nao_compareceu' then
    v_event := 'nao_compareceu';
  elsif new.status = 'cancelada' and coalesce(new.cancelled_by, '') = 'convidado' then
    v_event := 'cancelada';
  else
    return null;
  end if;

  select cv.id into v_conv from public.conversations cv
   where cv.organization_id = new.organization_id and cv.contact_id = new.contact_id and cv.last_inbound_at is not null
   order by cv.last_message_at desc nulls last limit 1;
  if v_conv is null then
    return null;
  end if;

  for f in select fl.id from public.followup_flows fl
            where fl.organization_id = new.organization_id and fl.status = 'ativo' and fl.entry_kind = 'agenda'
              and coalesce(fl.entry_params -> 'events', '[]'::jsonb) ? v_event
              and (fl.entry_params ->> 'event_type_id' is null
                   or (fl.entry_params ->> 'event_type_id')::uuid = new.event_type_id)
            order by fl.created_at loop
    exit when app.followup_enroll(new.organization_id, f.id, v_conv, new.lead_id) is not null;
  end loop;
  return null;
end $$;
create trigger followup_on_booking after insert or update of status, starts_at on public.bookings
  for each row execute function app.followup_on_booking();

-- Linha do tempo do lead: presença confirmada (pela equipe ou pelo agente). O worker pode
-- deixar uma observação curta do cliente em `app.booking_note` (set_config local).
create or replace function app.booking_confirmed_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_note text := nullif(left(coalesce(current_setting('app.booking_note', true), ''), 300), '');
begin
  if new.lead_id is null or new.confirmed_at is null or old.confirmed_at is not null then
    return null;
  end if;
  insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
  values (new.organization_id, new.lead_id, 'booking_confirmed', app.actor_kind_now(), app.actor_id_now(),
          jsonb_build_object('booking_id', new.id, 'title', new.title, 'starts_at', new.starts_at)
            || case when v_note is null then '{}'::jsonb else jsonb_build_object('note', v_note) end);
  return null;
end $$;
create trigger booking_confirmed_activity after update of confirmed_at on public.bookings
  for each row execute function app.booking_confirmed_activity();
