-- =============================================================================
-- Leadify · Fase 3b · Operação do atendimento.
-- Setores e rodízio, transferência auditada, notas internas, rascunhos, respostas
-- rápidas, opt-out (STOP), anti-ban por número e rate limit da API.
-- Visibilidade por setor: ADR 0013 (complementa a ADR 0009). Anti-ban: ADR 0014.
-- =============================================================================

create type public.availability_status as enum ('online', 'away', 'offline');
create type public.opt_out_source as enum ('stop', 'manual', 'campaign');
-- Mídia apagada pela retenção da organização (a mensagem fica).
alter type public.media_status add value if not exists 'expired';

-- -----------------------------------------------------------------------------
-- Setores
-- -----------------------------------------------------------------------------

create table public.sectors (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  -- Rodízio: conversa nova sem responsável vai para o atendente disponível com menos conversas.
  round_robin boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index sectors_name_unique on public.sectors (organization_id, lower(name)) where archived_at is null;

create table public.sector_members (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  sector_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Supervisor vê todas as conversas do setor, inclusive as de colegas (ADR 0013).
  is_supervisor boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (organization_id, sector_id) references public.sectors (organization_id, id) on delete cascade,
  unique (sector_id, user_id)
);
create index on public.sector_members (user_id);

create trigger sector_member_is_member before insert or update of user_id on public.sector_members
  for each row execute function app.assert_owner_is_member('user_id');

-- Disponibilidade do atendente (por organização) e capacidade de conversas abertas.
create table public.attendant_availability (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  status public.availability_status not null default 'offline',
  -- Máximo de conversas abertas atribuídas pelo rodízio. Nulo = sem limite.
  capacity int default 10 check (capacity is null or capacity between 1 and 500),
  last_assigned_at timestamptz,
  status_changed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create trigger availability_is_member before insert or update of user_id on public.attendant_availability
  for each row execute function app.assert_owner_is_member('user_id');

-- Só gerente muda a capacidade; o próprio atendente muda o status.
create or replace function app.availability_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not app.has_role(new.organization_id, 'manager') then
    if new.user_id <> auth.uid() then
      raise exception 'Só gerentes mudam a disponibilidade de outra pessoa.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.capacity is distinct from old.capacity then
      raise exception 'Só gerentes mudam a capacidade.' using errcode = '42501';
    end if;
    if tg_op = 'INSERT' then
      new.capacity := 10;
    end if;
  end if;
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    new.status_changed_at := now();
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger availability_guard before insert or update on public.attendant_availability
  for each row execute function app.availability_guard();

-- -----------------------------------------------------------------------------
-- Conexões: setor padrão e anti-ban (ADR 0014)
-- -----------------------------------------------------------------------------

alter table public.channel_sessions
  add column default_sector_id uuid,
  add column hourly_limit int default 60 check (hourly_limit is null or hourly_limit between 1 and 10000),
  add column daily_limit int default 500 check (daily_limit is null or daily_limit between 1 and 100000),
  -- {"start":"08:00","end":"20:00","days":[1,2,3,4,5,6]} no fuso da organização (0 = domingo).
  -- Nulo = envia a qualquer hora.
  add column send_window jsonb check (send_window is null or jsonb_typeof(send_window) = 'object'),
  add column warmup_enabled boolean not null default true,
  add column warmup_started_at timestamptz,
  -- Degraus do aquecimento: até o dia N, no máximo `daily` mensagens para quem não escreveu nas últimas 24 h.
  add column warmup_steps jsonb not null default
    '[{"until_day":3,"daily":30},{"until_day":7,"daily":80},{"until_day":14,"daily":200}]'
    check (jsonb_typeof(warmup_steps) = 'array'),
  add column min_interval_ms int not null default 2000 check (min_interval_ms between 0 and 600000),
  add column jitter_ms int not null default 3000 check (jitter_ms between 0 and 600000),
  add column last_dispatched_at timestamptz,
  add foreign key (organization_id, default_sector_id)
    references public.sectors (organization_id, id) on delete set null (default_sector_id);

grant select (default_sector_id, hourly_limit, daily_limit, send_window, warmup_enabled, warmup_started_at,
              warmup_steps, min_interval_ms, jitter_ms, last_dispatched_at)
  on public.channel_sessions to authenticated;
grant update (default_sector_id, hourly_limit, daily_limit, send_window, warmup_enabled, warmup_started_at,
              warmup_steps, min_interval_ms, jitter_ms)
  on public.channel_sessions to authenticated;

-- -----------------------------------------------------------------------------
-- Conversas: setor e espera por resposta (SLA básico)
-- -----------------------------------------------------------------------------

alter table public.conversations
  add column sector_id uuid,
  -- Desde quando o contato espera resposta (primeira mensagem dele sem resposta nossa).
  add column awaiting_since timestamptz,
  add foreign key (organization_id, sector_id) references public.sectors (organization_id, id) on delete set null (sector_id);
create index conversations_queue_idx on public.conversations (organization_id, sector_id, created_at)
  where assignee_kind is null and status in ('open', 'pending');

update public.conversations c set awaiting_since = (
  select min(m.sent_at) from public.messages m
   where m.conversation_id = c.id and m.direction = 'in'
     and m.sent_at > coalesce((select max(o.sent_at) from public.messages o
                                where o.conversation_id = c.id and o.direction = 'out'), '-infinity'));

-- Mensagens: quando saíram de fato (conta os tetos por hora/dia do anti-ban).
alter table public.messages add column dispatched_at timestamptz;
create index messages_dispatched_idx on public.messages (channel_session_id, dispatched_at)
  where dispatched_at is not null;
create index messages_held_idx on public.messages (channel_session_id, created_at, id) where status = 'held';

-- Resumo da conversa (3a) + espera por resposta.
create or replace function app.message_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  preview text := left(coalesce(nullif(btrim(new.body), ''),
                                case new.type
                                  when 'image' then '📷 Foto' when 'audio' then '🎤 Áudio'
                                  when 'video' then '🎬 Vídeo' when 'document' then '📄 ' || coalesce(new.media_filename, 'Documento')
                                  when 'sticker' then 'Figurinha' when 'location' then '📍 Localização'
                                  when 'contact' then '👤 Contato' else 'Mensagem' end), 160);
begin
  update public.conversations c set
    last_message_at = greatest(coalesce(c.last_message_at, new.sent_at), new.sent_at),
    last_message_preview = case when c.last_message_at is null or new.sent_at >= c.last_message_at
                                then preview else c.last_message_preview end,
    last_message_direction = case when c.last_message_at is null or new.sent_at >= c.last_message_at
                                  then new.direction else c.last_message_direction end,
    last_inbound_at = case when new.direction = 'in' then greatest(coalesce(c.last_inbound_at, new.sent_at), new.sent_at)
                           else c.last_inbound_at end,
    -- Responder (pelo Leadify ou pelo celular) conta como ter lido.
    unread_count = case when new.direction = 'in' then c.unread_count + 1 else 0 end,
    awaiting_since = case when new.direction = 'in' then coalesce(c.awaiting_since, new.sent_at) else null end,
    status = case when new.direction = 'in' and c.status in ('resolved', 'closed') then 'open' else c.status end,
    resolved_at = case when new.direction = 'in' and c.status in ('resolved', 'closed') then null else c.resolved_at end,
    snooze_until = case when new.direction = 'in' then null else c.snooze_until end
  where c.id = new.conversation_id;
  return null;
end $$;

-- Enviar e reenviar: "held" também volta para a fila (o job reavalia as regras).
create or replace function app.enqueue_message_jobs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.direction = 'out' and new.status = 'queued' and (tg_op = 'INSERT' or old.status not in ('queued', 'held')) then
    perform app.enqueue_job(new.organization_id, 'message.send',
                            jsonb_build_object('message_id', new.id, 'channel_session_id', new.channel_session_id),
                            'message.send:' || new.id);
  end if;
  if new.media_status = 'pending' and new.direction = 'in'
     and (tg_op = 'INSERT' or old.media_status is distinct from 'pending') then
    perform app.enqueue_job(new.organization_id, 'message.fetch_media', jsonb_build_object('message_id', new.id),
                            'message.fetch_media:' || new.id);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- Visibilidade por setor (ADR 0013)
-- -----------------------------------------------------------------------------

create or replace function app.user_sector_ids(p_supervisor_only boolean default false) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(sm.sector_id), '{}')
    from public.sector_members sm
    join public.sectors s on s.id = sm.sector_id and s.archived_at is null
   where sm.user_id = auth.uid() and (not p_supervisor_only or sm.is_supervisor)
$$;
grant execute on function app.user_sector_ids(boolean) to authenticated, service_role;

-- Atendente vê: as dele; as sem responsável sem setor ou de um setor dele (de contatos que
-- ele vê); todas as dos setores que supervisiona; as dos contatos da carteira dele.
create or replace function app.conversation_visible_v2(p_org uuid, p_assignee_kind public.assignee_kind,
                                                       p_assignee uuid, p_contact uuid, p_sector uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_org = any ((select app.crm_full_org_ids())::uuid[])
      or (p_org = any ((select app.user_org_ids())::uuid[])
          and (p_assignee = (select auth.uid())
               or (p_assignee_kind is null
                   and (p_sector is null or p_sector = any ((select app.user_sector_ids())::uuid[]))
                   and exists (select 1 from public.contacts c where c.id = p_contact))
               or (p_sector is not null and p_sector = any ((select app.user_sector_ids(true))::uuid[]))
               or exists (select 1 from public.contacts c
                           where c.id = p_contact and c.owner_user_id = (select auth.uid()))))
$$;
grant execute on function app.conversation_visible_v2(uuid, public.assignee_kind, uuid, uuid, uuid)
  to authenticated, service_role;

drop policy conversations_select on public.conversations;
drop policy conversations_update on public.conversations;
create policy conversations_select on public.conversations for select to authenticated
  using (app.conversation_visible_v2(organization_id, assignee_kind, assignee_user_id, contact_id, sector_id));
-- Atendente: muda status, assume para si ou devolve para a fila. Transferir para outra
-- pessoa ou setor passa por public.assign_conversation (regras + motivo + histórico).
create policy conversations_update on public.conversations for update to authenticated
  using (app.has_role(organization_id, 'agent')
         and app.conversation_visible_v2(organization_id, assignee_kind, assignee_user_id, contact_id, sector_id))
  with check (
    app.has_role(organization_id, 'manager')
    or (app.has_role(organization_id, 'agent')
        and (assignee_user_id is null or assignee_user_id = auth.uid()) and assignee_kind is distinct from 'ai_agent')
  );
drop function app.conversation_visible(uuid, public.assignee_kind, uuid, uuid);

-- -----------------------------------------------------------------------------
-- Histórico de atribuição (append-only)
-- -----------------------------------------------------------------------------

create table public.assignment_events (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  from_kind public.assignee_kind,
  from_user_id uuid references auth.users (id) on delete set null,
  from_sector_id uuid,
  to_kind public.assignee_kind,
  to_user_id uuid references auth.users (id) on delete set null,
  to_sector_id uuid,
  actor_kind public.actor_kind not null,
  actor_id uuid,
  reason text check (char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade
);
create index on public.assignment_events (conversation_id, created_at);

create or replace function app.assignment_events_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Apagar a conversa (cascata) ainda é permitido; editar o histórico, não.
  if tg_op = 'UPDATE' then
    raise exception 'assignment_events é append-only' using errcode = 'P0001', hint = 'audit_immutable';
  end if;
  return old;
end $$;

create trigger assignment_events_immutable before update on public.assignment_events
  for each row execute function app.assignment_events_immutable();

create or replace function app.record_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor_kind_setting text := nullif(current_setting('app.actor_kind', true), '');
begin
  if tg_op = 'INSERT' then
    if new.assignee_kind is null and new.sector_id is null then
      return null;
    end if;
  elsif new.assignee_kind is not distinct from old.assignee_kind
        and new.assignee_user_id is not distinct from old.assignee_user_id
        and new.assignee_agent_id is not distinct from old.assignee_agent_id
        and new.sector_id is not distinct from old.sector_id then
    return null;
  end if;

  insert into public.assignment_events (organization_id, conversation_id, from_kind, from_user_id, from_sector_id,
                                        to_kind, to_user_id, to_sector_id, actor_kind, actor_id, reason)
  values (new.organization_id, new.id,
          case when tg_op = 'UPDATE' then old.assignee_kind end,
          case when tg_op = 'UPDATE' then old.assignee_user_id end,
          case when tg_op = 'UPDATE' then old.sector_id end,
          new.assignee_kind, new.assignee_user_id, new.sector_id,
          coalesce(actor_kind_setting::public.actor_kind,
                   case when auth.uid() is not null then 'user' else 'system' end::public.actor_kind),
          coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, auth.uid()),
          nullif(current_setting('app.assignment_reason', true), ''));
  return null;
end $$;

create trigger record_assignment after insert or update of assignee_kind, assignee_user_id, assignee_agent_id, sector_id
  on public.conversations for each row execute function app.record_assignment();

-- -----------------------------------------------------------------------------
-- Rodízio: o worker distribui (job conversation.distribute). Trigger nunca faz HTTP.
-- Sem dedupe: cada job pega a trava da organização e distribui toda a fila, então
-- um evento que chega durante um job em andamento não se perde.
-- -----------------------------------------------------------------------------

create or replace function app.enqueue_distribution() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  org uuid := (to_jsonb(coalesce(new, old)) ->> 'organization_id')::uuid;
  needed boolean := false;
begin
  if tg_table_name = 'conversations' then
    needed := (new.assignee_kind is null and new.sector_id is not null and new.status in ('open', 'pending')
               and (tg_op = 'INSERT' or old.assignee_kind is not null or old.sector_id is distinct from new.sector_id
                    or old.status not in ('open', 'pending')))
           or (tg_op = 'UPDATE' and old.assignee_kind = 'user' and old.status in ('open', 'pending')
               and (new.status not in ('open', 'pending') or new.assignee_user_id is distinct from old.assignee_user_id));
  elsif tg_table_name = 'attendant_availability' then
    needed := new.status = 'online'
              and (tg_op = 'INSERT' or old.status <> 'online' or new.capacity is distinct from old.capacity);
  elsif tg_table_name = 'sector_members' then
    needed := true;
  elsif tg_table_name = 'sectors' then
    needed := new.round_robin and (not old.round_robin or (old.archived_at is not null and new.archived_at is null));
  end if;
  if needed then
    perform app.enqueue_job(org, 'conversation.distribute', '{}'::jsonb, null);
  end if;
  return null;
end $$;

create trigger enqueue_distribution after insert or update of assignee_kind, assignee_user_id, sector_id, status
  on public.conversations for each row execute function app.enqueue_distribution();
create trigger enqueue_distribution after insert or update of status, capacity
  on public.attendant_availability for each row execute function app.enqueue_distribution();
create trigger enqueue_distribution after insert on public.sector_members
  for each row execute function app.enqueue_distribution();
create trigger enqueue_distribution after update of round_robin, archived_at on public.sectors
  for each row execute function app.enqueue_distribution();

-- -----------------------------------------------------------------------------
-- Transferir / assumir / devolver (RPC): regras num lugar só, com motivo no histórico.
-- p_user e p_sector nulos = devolve para a fila (mantém o setor).
-- Só p_sector = vai para a fila do setor (o rodízio pode distribuir em seguida).
-- -----------------------------------------------------------------------------

create or replace function public.assign_conversation(p_conversation uuid, p_user uuid default null,
                                                      p_sector uuid default null, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if c.id is null
     or not app.conversation_visible_v2(c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id) then
    raise exception 'Conversa não encontrada' using errcode = 'P0002';
  end if;
  if not app.has_role(c.organization_id, 'agent') then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  if p_sector is not null and not exists (
    select 1 from public.sectors s where s.id = p_sector and s.organization_id = c.organization_id and s.archived_at is null
  ) then
    raise exception 'Setor não encontrado.' using errcode = 'P0001', hint = 'validation';
  end if;
  if p_user is not null and not exists (
    select 1 from public.organization_members m
     where m.organization_id = c.organization_id and m.user_id = p_user and m.status = 'active' and m.role <> 'viewer'
  ) then
    raise exception 'Escolha um atendente ativo da organização (leitores não recebem conversas).'
      using errcode = 'P0001', hint = 'validation';
  end if;
  if char_length(coalesce(p_reason, '')) > 500 then
    raise exception 'Motivo com mais de 500 caracteres.' using errcode = 'P0001', hint = 'validation';
  end if;

  perform set_config('app.assignment_reason', coalesce(btrim(p_reason), ''), true);
  update public.conversations set
    assignee_kind = case when p_user is not null then 'user'::public.assignee_kind end,
    assignee_user_id = p_user,
    assignee_agent_id = null,
    sector_id = coalesce(p_sector, c.sector_id),
    -- Transferida para alguém: volta a ficar aberta se estava adiada.
    snooze_until = case when p_user is distinct from c.assignee_user_id then null else c.snooze_until end
  where id = c.id;
  perform set_config('app.assignment_reason', '', true);
end $$;

revoke execute on function public.assign_conversation(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.assign_conversation(uuid, uuid, uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Notas internas e rascunhos
-- -----------------------------------------------------------------------------

create table public.conversation_notes (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  author_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade
);
create index on public.conversation_notes (conversation_id, created_at);

create table public.conversation_drafts (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  body text not null check (char_length(body) <= 4096),
  updated_at timestamptz not null default now(),
  primary key (conversation_id, user_id),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- Respostas rápidas
-- -----------------------------------------------------------------------------

create table public.quick_replies (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- Digitado depois da barra: "/preco".
  shortcut text not null check (shortcut ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 4096),
  -- Nulo = organização inteira; senão, só para quem é do setor (e gerentes).
  sector_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, sector_id) references public.sectors (organization_id, id) on delete cascade,
  unique (organization_id, shortcut)
);

-- -----------------------------------------------------------------------------
-- Opt-out (STOP): por telefone cifrado em blind index, sobrevive à anonimização do contato.
-- -----------------------------------------------------------------------------

create table public.opt_outs (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- blindIndex('whatsapp', telefone E.164 canônico ou chatId) com a DATA_ENCRYPTION_KEY.
  address_hash text not null check (char_length(address_hash) = 64),
  contact_id uuid,
  source public.opt_out_source not null,
  reason text check (char_length(reason) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  revoke_reason text check (char_length(revoke_reason) <= 300),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete set null (contact_id)
);
create unique index opt_outs_active_unique on public.opt_outs (organization_id, address_hash) where revoked_at is null;
create index on public.opt_outs (contact_id) where revoked_at is null;

-- Palavras que, sozinhas na mensagem, pedem para parar (sem acento, minúsculas).
alter table public.organizations
  add column stop_keywords text[] not null default array['parar', 'sair', 'stop', 'descadastrar'];
grant update (stop_keywords) on public.organizations to authenticated;

-- -----------------------------------------------------------------------------
-- Rate limit da API (janela fixa). Unlogged: perder no restart só zera as janelas.
-- -----------------------------------------------------------------------------

create unlogged table public.api_rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start)
);

-- Conta uma requisição e devolve o total da janela (uma ida ao banco por requisição).
create or replace function app.hit_rate_limit(p_bucket text, p_window_seconds int)
returns table (hits int, window_start timestamptz) language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  ws timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
begin
  return query
    insert into public.api_rate_limits as r (bucket, window_start, hits) values (p_bucket, ws, 1)
    on conflict (bucket, window_start) do update set hits = r.hits + 1
    returning r.hits, r.window_start;
end $$;
revoke execute on function app.hit_rate_limit(text, int) from public;
grant execute on function app.hit_rate_limit(text, int) to service_role;

-- -----------------------------------------------------------------------------
-- updated_at, auditoria, sinais
-- -----------------------------------------------------------------------------

create trigger touch_updated_at before update on public.sectors
  for each row execute function app.touch_updated_at();
create trigger touch_updated_at before update on public.quick_replies
  for each row execute function app.touch_updated_at();
create trigger touch_updated_at before update on public.opt_outs
  for each row execute function app.touch_updated_at();

do $$
declare t text;
begin
  foreach t in array array['sectors', 'sector_members', 'attendant_availability', 'conversation_notes',
                           'quick_replies', 'opt_outs'] loop
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

create or replace function app.signal_conversation_child() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
begin
  perform app.emit_signal((rec ->> 'organization_id')::uuid, 'conversation', (rec ->> 'conversation_id')::uuid);
  return null;
end $$;

create trigger signal_note after insert on public.conversation_notes
  for each row execute function app.signal_conversation_child();
create trigger signal_assignment after insert on public.assignment_events
  for each row execute function app.signal_conversation_child();

create or replace function app.signal_availability() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_signal(new.organization_id, 'availability', new.user_id);
  return null;
end $$;

create trigger signal_availability after insert or update on public.attendant_availability
  for each row execute function app.signal_availability();

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.sectors enable row level security;
alter table public.sector_members enable row level security;
alter table public.attendant_availability enable row level security;
alter table public.assignment_events enable row level security;
alter table public.conversation_notes enable row level security;
alter table public.conversation_drafts enable row level security;
alter table public.quick_replies enable row level security;
alter table public.opt_outs enable row level security;
alter table public.api_rate_limits enable row level security;

grant all on public.sectors, public.sector_members, public.attendant_availability, public.assignment_events,
  public.conversation_notes, public.conversation_drafts, public.quick_replies, public.opt_outs,
  public.api_rate_limits to service_role;

-- Setores: todos os membros veem (para transferir e filtrar); gerente administra.
grant select, insert (organization_id, name, round_robin), update (name, round_robin, archived_at)
  on public.sectors to authenticated;
create policy sectors_select on public.sectors for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy sectors_insert on public.sectors for insert to authenticated
  with check (app.has_role(organization_id, 'manager'));
create policy sectors_update on public.sectors for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

grant select, insert (organization_id, sector_id, user_id, is_supervisor), update (is_supervisor), delete
  on public.sector_members to authenticated;
create policy sector_members_select on public.sector_members for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy sector_members_write on public.sector_members for all to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

-- Disponibilidade: todos veem quem está online; cada um muda o próprio status; gerente, tudo.
grant select, insert (organization_id, user_id, status, capacity), update (status, capacity)
  on public.attendant_availability to authenticated;
create policy availability_select on public.attendant_availability for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy availability_insert on public.attendant_availability for insert to authenticated
  with check (app.has_role(organization_id, 'agent') and (user_id = auth.uid() or app.has_role(organization_id, 'manager')));
create policy availability_update on public.attendant_availability for update to authenticated
  using (app.has_role(organization_id, 'agent') and (user_id = auth.uid() or app.has_role(organization_id, 'manager')))
  with check (user_id = auth.uid() or app.has_role(organization_id, 'manager'));

-- Histórico de atribuição: segue a conversa. Só triggers escrevem.
grant select on public.assignment_events to authenticated;
create policy assignment_events_select on public.assignment_events for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = assignment_events.conversation_id));

-- Notas: aparecem para quem vê a conversa; atendente+ escreve; ninguém edita (auditadas).
grant select, insert (organization_id, conversation_id, author_id, body) on public.conversation_notes to authenticated;
create policy conversation_notes_select on public.conversation_notes for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_notes.conversation_id));
create policy conversation_notes_insert on public.conversation_notes for insert to authenticated with check (
  app.has_role(organization_id, 'agent') and author_id = auth.uid()
  and exists (select 1 from public.conversations c where c.id = conversation_notes.conversation_id)
);

-- Rascunhos: só do próprio usuário.
grant select, insert (organization_id, conversation_id, user_id, body), update (body, updated_at), delete
  on public.conversation_drafts to authenticated;
create policy conversation_drafts_own on public.conversation_drafts for all to authenticated
  using (user_id = auth.uid() and organization_id = any ((select app.user_org_ids())::uuid[]))
  with check (user_id = auth.uid() and app.has_role(organization_id, 'agent')
              and exists (select 1 from public.conversations c where c.id = conversation_drafts.conversation_id));

-- Respostas rápidas: da organização ou do setor da pessoa; gerente administra.
grant select, insert (organization_id, shortcut, title, body, sector_id, created_by),
  update (shortcut, title, body, sector_id), delete on public.quick_replies to authenticated;
create policy quick_replies_select on public.quick_replies for select to authenticated using (
  organization_id = any ((select app.user_org_ids())::uuid[])
  and (sector_id is null or sector_id = any ((select app.user_sector_ids())::uuid[])
       or app.has_role(organization_id, 'manager'))
);
create policy quick_replies_write on public.quick_replies for all to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

-- Opt-out: atendente+ registra manualmente; só gerente reverte. Linhas nunca são apagadas.
grant select, insert (organization_id, address_hash, contact_id, source, reason, created_by),
  update (revoked_at, revoked_by, revoke_reason) on public.opt_outs to authenticated;
create policy opt_outs_select on public.opt_outs for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy opt_outs_insert on public.opt_outs for insert to authenticated
  with check (app.has_role(organization_id, 'agent') and source = 'manual' and created_by = auth.uid());
create policy opt_outs_update on public.opt_outs for update to authenticated
  using (app.has_role(organization_id, 'manager'))
  with check (app.has_role(organization_id, 'manager') and revoked_by = auth.uid());

-- api_rate_limits: só o servidor (sem grants para authenticated).
