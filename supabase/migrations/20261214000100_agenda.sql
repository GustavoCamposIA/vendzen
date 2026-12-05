-- =============================================================================
-- Fase 8a — Agenda própria com Google Meet (ADR 0032)
--
-- Cada pessoa tem os horários da semana (availability_schedules), os tipos de reunião
-- (booking_event_types) e, se quiser, a conta Google conectada (calendar_connections).
-- Reuniões (bookings) nascem pela página pública, pela equipe ou (8b) pelo agente.
-- Horário dobrado é impossível no banco (exclude using gist). O trigger marca o aviso
-- pendente e cria o job `booking.sync` no mesmo commit; o worker cria/muda/apaga o
-- evento no Google (com o Meet) e manda os e-mails. Trigger nunca faz HTTP.
-- =============================================================================

create extension if not exists btree_gist with schema extensions;

-- -----------------------------------------------------------------------------
-- Tabelas
-- -----------------------------------------------------------------------------

-- Conta Google de uma pessoa nesta empresa. O refresh token fica cifrado
-- (integrationSecretKeys) e nunca é legível por authenticated: o servidor grava por
-- asOrg depois de conferir quem é a pessoa.
create table public.calendar_connections (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null default 'google' check (provider in ('google')),
  account_email text not null check (char_length(account_email) between 3 and 254),
  refresh_token_enc text not null,
  scopes text[] not null default '{}',
  status text not null default 'ativa' check (status in ('ativa', 'erro')),
  last_error text check (char_length(last_error) <= 500),
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id, provider)
);

-- Semana padrão e exceções por data, no fuso da pessoa. Formato (validado em @vendzen/core):
--   weekly    {"1": [["09:00","12:00"],["14:00","18:00"]], ...}  (0 = domingo … 6 = sábado)
--   overrides [{"date": "2026-12-25", "intervals": []}, ...]    (lista vazia = folga)
create table public.availability_schedules (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  timezone text not null default 'America/Sao_Paulo' check (char_length(timezone) between 1 and 64),
  weekly jsonb not null default '{"1":[["09:00","18:00"]],"2":[["09:00","18:00"]],"3":[["09:00","18:00"]],"4":[["09:00","18:00"]],"5":[["09:00","18:00"]]}'
    check (jsonb_typeof(weekly) = 'object'),
  overrides jsonb not null default '[]' check (jsonb_typeof(overrides) = 'array' and jsonb_array_length(overrides) <= 366),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id)
);

create table public.booking_event_types (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  -- Parte da URL pública /agendar/{empresa}/{slug}: única na empresa.
  slug extensions.citext not null check (slug ~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'),
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 1000),
  duration_minutes int not null default 30 check (duration_minutes between 5 and 480),
  location_kind text not null default 'google_meet' check (location_kind in ('google_meet', 'telefone', 'presencial', 'link')),
  location_value text not null default '' check (char_length(location_value) <= 500),
  buffer_before_minutes int not null default 0 check (buffer_before_minutes between 0 and 240),
  buffer_after_minutes int not null default 0 check (buffer_after_minutes between 0 and 240),
  min_notice_minutes int not null default 240 check (min_notice_minutes between 0 and 43200),
  max_days_ahead int not null default 30 check (max_days_ahead between 1 and 365),
  slot_step_minutes int not null default 30 check (slot_step_minutes between 5 and 240),
  daily_limit int check (daily_limit between 1 and 50),
  -- Perguntas extras do formulário (nome, e-mail e WhatsApp são sempre pedidos).
  questions jsonb not null default '[]' check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) <= 10),
  -- Ao agendar, o lead do contato vai para esta etapa (nulo = não mexe no funil).
  pipeline_id uuid,
  stage_id uuid,
  email_note text not null default '' check (char_length(email_note) <= 1000),
  status text not null default 'ativo' check (status in ('ativo', 'pausado')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, slug),
  foreign key (organization_id, pipeline_id, stage_id) references public.stages (organization_id, pipeline_id, id),
  check ((pipeline_id is null) = (stage_id is null))
);
create index on public.booking_event_types (organization_id, owner_user_id);

create table public.bookings (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  event_type_id uuid not null,
  -- Quem atende = dono do tipo de reunião (o trigger preenche).
  host_user_id uuid not null references auth.users (id) on delete cascade,
  contact_id uuid,
  lead_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  invitee_timezone text not null default 'America/Sao_Paulo' check (char_length(invitee_timezone) between 1 and 64),
  status text not null default 'agendada' check (status in ('agendada', 'cancelada', 'nao_compareceu', 'realizada')),
  invitee_name text not null check (char_length(invitee_name) between 1 and 120),
  invitee_email text check (char_length(invitee_email) <= 254),
  invitee_phone text check (char_length(invitee_phone) <= 32),
  answers jsonb not null default '{}' check (jsonb_typeof(answers) = 'object'),
  -- Retrato do tipo de reunião na hora de marcar (mudar o tipo depois não muda a reunião).
  title text not null check (char_length(title) between 1 and 120),
  location_kind text not null check (location_kind in ('google_meet', 'telefone', 'presencial', 'link')),
  location_value text not null default '' check (char_length(location_value) <= 500),
  meet_url text check (char_length(meet_url) <= 500),
  google_event_id text check (char_length(google_event_id) <= 1024),
  google_ical_uid text check (char_length(google_ical_uid) <= 1024),
  google_status text not null default 'pendente' check (google_status in ('pendente', 'ok', 'sem_google', 'erro')),
  google_error text check (char_length(google_error) <= 500),
  -- Aviso que o worker ainda precisa mandar (o trigger marca; o worker limpa).
  notify_pending text check (notify_pending in ('confirmacao', 'remarcacao', 'cancelamento')),
  source text not null check (source in ('pagina', 'ai_agent', 'equipe', 'api')),
  cancel_reason text check (char_length(cancel_reason) <= 500),
  cancelled_by text check (cancelled_by in ('convidado', 'equipe', 'sistema')),
  cancelled_at timestamptz,
  reschedule_count int not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, event_type_id) references public.booking_event_types (organization_id, id),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete set null (contact_id),
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete set null (lead_id),
  check (ends_at > starts_at),
  -- A mesma pessoa nunca tem duas reuniões agendadas que se sobrepõem.
  constraint bookings_no_overlap exclude using gist (
    organization_id with =, host_user_id with =, tstzrange(starts_at, ends_at) with &&
  ) where (status = 'agendada')
);
create index on public.bookings (organization_id, host_user_id, starts_at);
create index on public.bookings (organization_id, starts_at);
create index on public.bookings (organization_id, contact_id);
create index on public.bookings (organization_id, event_type_id, starts_at);

-- -----------------------------------------------------------------------------
-- Regras
-- -----------------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['calendar_connections', 'availability_schedules', 'booking_event_types', 'bookings'] loop
    execute format('create trigger touch_updated_at before update on public.%I
                    for each row execute function app.touch_updated_at()', t);
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

-- Dono da agenda / do tipo de reunião é membro ativo, atendente ou acima.
create or replace function app.calendar_owner_is_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
begin
  if not exists (select 1 from public.organization_members m
                  where m.organization_id = new.organization_id and m.user_id = u and m.status = 'active'
                    and m.role in ('agent', 'manager', 'admin')) then
    raise exception 'A agenda precisa ser de um atendente desta organização' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

create trigger calendar_owner_is_member before insert or update of user_id on public.availability_schedules
  for each row execute function app.calendar_owner_is_member('user_id');
create trigger calendar_owner_is_member before insert or update of owner_user_id on public.booking_event_types
  for each row execute function app.calendar_owner_is_member('owner_user_id');

-- Reunião: quem atende é o dono do tipo; o retrato do tipo entra se não vier; marca o
-- aviso pendente (confirmação, remarcação ou cancelamento).
create or replace function app.booking_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t public.booking_event_types;
begin
  if tg_op = 'INSERT' then
    select * into t from public.booking_event_types
     where organization_id = new.organization_id and id = new.event_type_id;
    if t.id is null then
      raise exception 'Tipo de reunião não encontrado' using errcode = 'P0002';
    end if;
    new.host_user_id := t.owner_user_id;
    new.title := coalesce(nullif(new.title, ''), t.name);
    new.location_kind := coalesce(new.location_kind, t.location_kind);
    if new.location_value is null or new.location_value = '' then
      new.location_value := t.location_value;
    end if;
    new.notify_pending := case when new.status = 'agendada' then 'confirmacao' end;
    return new;
  end if;

  if new.event_type_id is distinct from old.event_type_id or new.host_user_id is distinct from old.host_user_id then
    raise exception 'O tipo e quem atende não mudam depois de marcada' using errcode = 'P0001', hint = 'validation';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'cancelada' then
      raise exception 'Reunião cancelada não volta' using errcode = 'P0001', hint = 'validation';
    end if;
    if new.status = 'cancelada' then
      new.cancelled_at := now();
      new.cancelled_by := coalesce(new.cancelled_by, case when auth.uid() is not null then 'equipe' else 'sistema' end);
      new.notify_pending := 'cancelamento';
    end if;
  elsif new.status = 'agendada' and (new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at) then
    new.reschedule_count := old.reschedule_count + 1;
    new.notify_pending := 'remarcacao';
  end if;
  return new;
end $$;

create trigger booking_before_write before insert or update on public.bookings
  for each row execute function app.booking_before_write();

-- Google e e-mails: um job por mudança relevante (o worker sincroniza com o estado atual,
-- então dois jobs seguidos não fazem mal). Reunião que já passou não dispara nada.
create or replace function app.booking_enqueue_sync() returns trigger
language plpgsql security definer set search_path = '' as $$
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
  return null;
end $$;

create trigger booking_enqueue_sync after insert or update of status, starts_at, ends_at on public.bookings
  for each row execute function app.booking_enqueue_sync();

-- Tempo real: a agenda recarrega sozinha (só ids no sinal).
create trigger signal_booking after insert or update on public.bookings
  for each row execute function app.signal_row('booking');
create trigger signal_calendar_connection after insert or update or delete on public.calendar_connections
  for each row execute function app.signal_row('calendar');

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.calendar_connections enable row level security;
alter table public.availability_schedules enable row level security;
alter table public.booking_event_types enable row level security;
alter table public.bookings enable row level security;
grant all on public.calendar_connections, public.availability_schedules, public.booking_event_types, public.bookings
  to service_role;

-- Conexão Google: a própria pessoa e o gerente veem o status; ninguém lê o token, e só o
-- servidor grava (conectar, desconectar, marcar erro).
grant select (id, organization_id, user_id, provider, account_email, scopes, status, last_error, last_checked_at,
              created_at, updated_at)
  on public.calendar_connections to authenticated;
create policy calendar_connections_select on public.calendar_connections for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and (user_id = (select auth.uid()) or app.has_role(organization_id, 'manager')));

-- Horários: a própria pessoa (atendente ou acima) ou o gerente.
grant select on public.availability_schedules to authenticated;
grant insert (organization_id, user_id, timezone, weekly, overrides) on public.availability_schedules to authenticated;
grant update (timezone, weekly, overrides) on public.availability_schedules to authenticated;
grant delete on public.availability_schedules to authenticated;
create policy availability_schedules_select on public.availability_schedules for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and (user_id = (select auth.uid()) or app.has_role(organization_id, 'manager')));
create policy availability_schedules_insert on public.availability_schedules for insert to authenticated
  with check ((user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));
create policy availability_schedules_update on public.availability_schedules for update to authenticated
  using ((user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'))
  with check ((user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));
create policy availability_schedules_delete on public.availability_schedules for delete to authenticated
  using ((user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));

-- Tipos de reunião: todos da empresa veem; mexe o dono (atendente ou acima) ou o gerente.
grant select on public.booking_event_types to authenticated;
grant insert (organization_id, owner_user_id, slug, name, description, duration_minutes, location_kind, location_value,
              buffer_before_minutes, buffer_after_minutes, min_notice_minutes, max_days_ahead, slot_step_minutes,
              daily_limit, questions, pipeline_id, stage_id, email_note, status, created_by)
  on public.booking_event_types to authenticated;
grant update (owner_user_id, slug, name, description, duration_minutes, location_kind, location_value,
              buffer_before_minutes, buffer_after_minutes, min_notice_minutes, max_days_ahead, slot_step_minutes,
              daily_limit, questions, pipeline_id, stage_id, email_note, status)
  on public.booking_event_types to authenticated;
grant delete on public.booking_event_types to authenticated;
create policy booking_event_types_select on public.booking_event_types for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy booking_event_types_insert on public.booking_event_types for insert to authenticated
  with check ((owner_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));
create policy booking_event_types_update on public.booking_event_types for update to authenticated
  using ((owner_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'))
  with check ((owner_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));
create policy booking_event_types_delete on public.booking_event_types for delete to authenticated
  using ((owner_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));

-- Reuniões: quem atende, o gerente, e quem já vê o contato (a subconsulta obedece à RLS
-- de contacts, ou seja, à carteira). Ninguém apaga: cancela.
grant select on public.bookings to authenticated;
grant insert (organization_id, event_type_id, contact_id, lead_id, starts_at, ends_at, invitee_timezone, invitee_name,
              invitee_email, invitee_phone, answers, title, location_kind, location_value, source, created_by)
  on public.bookings to authenticated;
grant update (status, starts_at, ends_at, cancel_reason, cancelled_by, contact_id, lead_id) on public.bookings to authenticated;
create policy bookings_select on public.bookings for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and (host_user_id = (select auth.uid()) or app.has_role(organization_id, 'manager')
              or (contact_id is not null and exists (select 1 from public.contacts c where c.id = bookings.contact_id))));
create policy bookings_insert on public.bookings for insert to authenticated
  with check (app.has_role(organization_id, 'agent')
              and (host_user_id = (select auth.uid()) or app.has_role(organization_id, 'manager')));
create policy bookings_update on public.bookings for update to authenticated
  using ((host_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'))
  with check ((host_user_id = (select auth.uid()) and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'));

-- -----------------------------------------------------------------------------
-- LGPD: as reuniões do titular perdem nome, e-mail, telefone e respostas (a reunião em
-- si, horário e quem atendeu, é da empresa). A cascata antiga continua a mesma.
-- -----------------------------------------------------------------------------

alter function app.erase_contact(uuid, uuid) rename to erase_contact_base;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  update public.bookings b
     set invitee_name = 'Contato anonimizado', invitee_email = null, invitee_phone = null, answers = '{}',
         cancel_reason = null
   where b.organization_id = p_org
     and b.contact_id in (select c.id from public.contacts c
                           where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact));
  get diagnostics n = row_count;
  receipt := app.erase_contact_base(p_org, p_contact);
  return receipt || jsonb_build_object('reunioes', n);
end $$;

revoke execute on function app.erase_contact_base(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
