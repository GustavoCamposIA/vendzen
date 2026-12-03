-- =============================================================================
-- Leadify · Fase 3a · WhatsApp (WAHA) e inbox.
-- Canal e identidade do contato: ADR 0012. Tempo real por sinais: ADR 0011.
-- Status de conversa separado do responsável: ADR 0004. Carteira: ADR 0009.
-- =============================================================================

create type public.channel_provider as enum ('waha');
create type public.channel_status as enum ('stopped', 'starting', 'scan_qr_code', 'working', 'failed', 'unreachable');
create type public.conversation_status as enum ('open', 'pending', 'resolved', 'closed', 'archived');
create type public.assignee_kind as enum ('user', 'ai_agent');
create type public.message_direction as enum ('in', 'out');
create type public.message_type as enum ('text', 'image', 'audio', 'video', 'document', 'sticker', 'location',
                                         'contact', 'unsupported');
create type public.message_status as enum ('received', 'queued', 'held', 'sent', 'delivered', 'read', 'failed');
create type public.media_status as enum ('none', 'pending', 'ready', 'failed');
create type public.message_sender as enum ('contact', 'user', 'ai_agent', 'automation', 'campaign', 'system');

-- -----------------------------------------------------------------------------
-- Sinais de tempo real (ADR 0011): só ids, nunca conteúdo. Entregues após o commit.
-- -----------------------------------------------------------------------------

create or replace function app.emit_signal(p_org uuid, p_kind text, p_id uuid, p_extra jsonb default '{}')
returns void language sql volatile set search_path = '' as $$
  select pg_notify('leadify_events',
                   (jsonb_build_object('org', p_org, 'kind', p_kind, 'id', p_id) || coalesce(p_extra, '{}'))::text)
$$;

create or replace function app.signal_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
  extra jsonb := '{}';
begin
  if tg_argv[0] = 'message' then
    extra := jsonb_build_object('conversation', rec ->> 'conversation_id');
  end if;
  perform app.emit_signal((rec ->> 'organization_id')::uuid, tg_argv[0], (rec ->> 'id')::uuid, extra);
  return null;
end $$;

-- O kanban troca o polling pelos sinais.
create trigger signal_lead after insert or update or delete on public.leads
  for each row execute function app.signal_row('lead');

-- -----------------------------------------------------------------------------
-- Conexões (números) — channel_sessions
-- -----------------------------------------------------------------------------

create table public.channel_sessions (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  provider public.channel_provider not null default 'waha',
  name text not null check (char_length(name) between 1 and 80),
  -- Nome da sessão no WAHA (um servidor atende todas as organizações).
  external_name text generated always as ('lfy_' || replace(id::text, '-', '')) stored,
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  profile_name text,
  status public.channel_status not null default 'stopped',
  status_detail text,
  status_changed_at timestamptz not null default now(),
  last_event_at timestamptz,
  -- Segredo do HMAC do webhook, cifrado (ADR 0012). Nunca legível por authenticated.
  webhook_secret_enc text not null,
  -- Credenciais próprias do número (Meta, Fase 9). O WAHA usa a credencial da plataforma.
  credentials_enc text,
  entry_pipeline_id uuid,
  entry_stage_id uuid,
  create_lead_on_new_conversation boolean not null default false,
  archived_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (external_name),
  foreign key (organization_id, entry_pipeline_id) references public.pipelines (organization_id, id),
  foreign key (organization_id, entry_stage_id) references public.stages (organization_id, id),
  check (not create_lead_on_new_conversation or (entry_pipeline_id is not null and entry_stage_id is not null))
);
-- Um número conectado (não arquivado) pertence a uma organização só.
create unique index channel_sessions_phone_unique on public.channel_sessions (phone_e164)
  where phone_e164 is not null and archived_at is null;
create index on public.channel_sessions (organization_id, created_at);

-- A etapa de entrada precisa ser do funil de entrada.
create or replace function app.channel_entry_stage_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.entry_stage_id is not null and not exists (
    select 1 from public.stages s where s.id = new.entry_stage_id and s.pipeline_id = new.entry_pipeline_id
  ) then
    raise exception 'A etapa de entrada precisa ser do funil escolhido.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

create trigger channel_entry_stage_check before insert or update of entry_pipeline_id, entry_stage_id
  on public.channel_sessions for each row execute function app.channel_entry_stage_check();

-- -----------------------------------------------------------------------------
-- Identidade do contato no canal (ADR 0012): "123@lid", "5511…@c.us"
-- -----------------------------------------------------------------------------

create table public.contact_identities (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id uuid not null,
  provider public.channel_provider not null,
  external_id text not null check (char_length(external_id) between 3 and 120),
  display_name text,
  created_at timestamptz not null default now(),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  unique (organization_id, provider, external_id)
);
create index on public.contact_identities (contact_id);

-- -----------------------------------------------------------------------------
-- Conversas e mensagens
-- -----------------------------------------------------------------------------

-- Uma conversa por (número, contato), como um chat do WhatsApp: resolvida é reaberta
-- quando o contato escreve de novo.
create table public.conversations (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  channel_session_id uuid not null,
  contact_id uuid not null,
  -- Para onde enviar no WAHA (chatId). Nulo até ser resolvido (conversa iniciada por nós).
  external_chat_id text,
  status public.conversation_status not null default 'open',
  assignee_kind public.assignee_kind,
  assignee_user_id uuid references auth.users (id) on delete set null,
  -- FK para ai_agents entra na Fase 4 (ADR 0004).
  assignee_agent_id uuid,
  unread_count int not null default 0 check (unread_count >= 0),
  last_message_at timestamptz,
  last_message_preview text,
  last_message_direction public.message_direction,
  last_inbound_at timestamptz,
  snooze_until timestamptz,
  bot_silenced_until timestamptz,
  tags text[] not null default '{}',
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (channel_session_id, contact_id),
  foreign key (organization_id, channel_session_id) references public.channel_sessions (organization_id, id),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  -- CASE (e não OR): uma comparação com NULL não pode deixar a CHECK passar.
  check (case assignee_kind
           when 'user' then assignee_user_id is not null and assignee_agent_id is null
           when 'ai_agent' then assignee_agent_id is not null and assignee_user_id is null
           else assignee_user_id is null and assignee_agent_id is null
         end)
);
create index conversations_inbox_idx on public.conversations (organization_id, last_message_at desc nulls last, id desc);
create index conversations_assignee_idx on public.conversations (organization_id, assignee_user_id)
  where status in ('open', 'pending');
create index on public.conversations (contact_id);

create table public.messages (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  channel_session_id uuid not null,
  direction public.message_direction not null,
  type public.message_type not null default 'text',
  body text check (char_length(body) <= 65536),
  media_status public.media_status not null default 'none',
  media_path text,
  media_mime text,
  media_size bigint,
  media_filename text,
  status public.message_status not null,
  held_reason text,
  error text,
  sent_via public.message_sender not null,
  sent_by uuid references auth.users (id) on delete set null,
  reply_to_id uuid,
  reply_to_external_id text,
  reactions jsonb not null default '{}',
  edited_at timestamptz,
  revoked_at timestamptz,
  derived_text text,
  external_id text,
  -- Horário da mensagem no WhatsApp (recebidas) ou do pedido de envio (enviadas). Ordena a conversa.
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, channel_session_id) references public.channel_sessions (organization_id, id),
  foreign key (organization_id, reply_to_id) references public.messages (organization_id, id) on delete set null (reply_to_id),
  check ((direction = 'in') = (status = 'received')),
  check ((direction = 'in') = (sent_via = 'contact')),
  check (body is not null or media_status <> 'none' or type = 'unsupported')
);
create unique index messages_external_unique on public.messages (organization_id, channel_session_id, external_id)
  where external_id is not null;
create index messages_thread_idx on public.messages (conversation_id, sent_at desc, id desc);
create index messages_outbox_idx on public.messages (channel_session_id, created_at, id) where status = 'queued';

-- Eventos recebidos dos provedores (webhooks), idempotentes por external_id.
create table public.event_log (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  source text not null check (source in ('waha')),
  channel_session_id uuid,
  external_id text not null check (char_length(external_id) <= 300),
  type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  foreign key (organization_id, channel_session_id) references public.channel_sessions (organization_id, id),
  unique (organization_id, source, external_id)
);
create index on public.event_log (organization_id, received_at desc);
create index event_log_unprocessed_idx on public.event_log (received_at) where processed_at is null;

-- -----------------------------------------------------------------------------
-- Regras
-- -----------------------------------------------------------------------------

create or replace function app.channel_status_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.status_changed_at := now();
  end if;
  return new;
end $$;

create trigger channel_status_touch before update of status on public.channel_sessions
  for each row execute function app.channel_status_touch();

-- A mensagem e a conversa precisam ser do mesmo número.
create or replace function app.message_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversations c
                  where c.id = new.conversation_id and c.channel_session_id = new.channel_session_id) then
    raise exception 'Mensagem e conversa de números diferentes' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

create trigger message_before_insert before insert on public.messages
  for each row execute function app.message_before_insert();

-- Resumo da conversa (lista da inbox) e reabertura quando o contato escreve.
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
    status = case when new.direction = 'in' and c.status in ('resolved', 'closed') then 'open' else c.status end,
    resolved_at = case when new.direction = 'in' and c.status in ('resolved', 'closed') then null else c.resolved_at end,
    snooze_until = case when new.direction = 'in' then null else c.snooze_until end
  where c.id = new.conversation_id;
  return null;
end $$;

create trigger message_after_insert after insert on public.messages
  for each row execute function app.message_after_insert();

create or replace function app.conversation_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.resolved_at := case when new.status in ('resolved', 'closed') then now() else null end;
  end if;
  return new;
end $$;

create trigger conversation_before_update before update of status on public.conversations
  for each row execute function app.conversation_before_update();

-- Usuário responsável apagado (FK "set null"): a conversa volta para a fila.
create or replace function app.conversation_assignee_cleared() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.assignee_kind = 'user' and new.assignee_user_id is null and old.assignee_user_id is not null then
    new.assignee_kind := null;
  end if;
  return new;
end $$;

create trigger conversation_assignee_cleared before update of assignee_user_id on public.conversations
  for each row execute function app.conversation_assignee_cleared();

-- Fila (ADR 0008): webhooks, envio e mídia vão para o worker. Trigger nunca faz HTTP.
create or replace function app.enqueue_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.enqueue_job(new.organization_id, 'channel.event', jsonb_build_object('event_id', new.id),
                          'channel.event:' || new.id);
  return null;
end $$;

create trigger enqueue_event after insert on public.event_log
  for each row when (new.processed_at is null) execute function app.enqueue_event();

create or replace function app.enqueue_message_jobs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.direction = 'out' and new.status = 'queued' and (tg_op = 'INSERT' or old.status is distinct from 'queued') then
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

create trigger enqueue_message_jobs after insert or update of status, media_status on public.messages
  for each row execute function app.enqueue_message_jobs();

-- Sinais de tempo real.
create trigger signal_conversation after insert or update or delete on public.conversations
  for each row execute function app.signal_row('conversation');
create trigger signal_message after insert or update on public.messages
  for each row execute function app.signal_row('message');
create trigger signal_channel after insert or update on public.channel_sessions
  for each row execute function app.signal_row('channel');

-- updated_at, responsável e auditoria. Mensagens e eventos não passam pela auditoria
-- (volume alto; a própria tabela é o registro).
do $$
declare t text;
begin
  foreach t in array array['channel_sessions', 'conversations', 'messages'] loop
    execute format('create trigger touch_updated_at before update on public.%I
                    for each row execute function app.touch_updated_at()', t);
  end loop;
end $$;

create trigger audit_row after insert or update or delete on public.channel_sessions
  for each row execute function app.audit_row();
-- Na conversa, só o que é decisão de alguém (status e responsável), não o resumo da lista.
create trigger audit_row after insert or delete on public.conversations
  for each row execute function app.audit_row();
create trigger audit_row_decisions after update of status, assignee_kind, assignee_user_id, assignee_agent_id
  on public.conversations for each row execute function app.audit_row();

create trigger owner_is_member before insert or update of assignee_user_id on public.conversations
  for each row execute function app.assert_owner_is_member('assignee_user_id');

-- -----------------------------------------------------------------------------
-- Mesclar contatos: agora leva também identidades e conversas.
-- Se os dois têm conversa no mesmo número, as mensagens vão para a do contato mantido.
-- -----------------------------------------------------------------------------

create or replace function app.merge_contact_channels(p_org uuid, p_keep uuid, p_merge uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  conv record;
  target uuid;
begin
  update public.contact_identities set contact_id = p_keep
   where contact_id = p_merge and organization_id = p_org;

  for conv in select * from public.conversations where contact_id = p_merge and organization_id = p_org loop
    select id into target from public.conversations
     where contact_id = p_keep and channel_session_id = conv.channel_session_id and organization_id = p_org;
    if target is null then
      update public.conversations set contact_id = p_keep where id = conv.id;
    else
      update public.messages set conversation_id = target where conversation_id = conv.id;
      update public.conversations t set
        unread_count = t.unread_count + conv.unread_count,
        last_message_at = greatest(t.last_message_at, conv.last_message_at),
        last_inbound_at = greatest(t.last_inbound_at, conv.last_inbound_at),
        external_chat_id = coalesce(t.external_chat_id, conv.external_chat_id)
       where t.id = target;
      delete from public.conversations where id = conv.id;
    end if;
  end loop;
end $$;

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
  perform app.merge_contact_channels(k.organization_id, k.id, m.id);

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

alter table public.channel_sessions enable row level security;
alter table public.contact_identities enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.event_log enable row level security;

grant all on public.channel_sessions, public.contact_identities, public.conversations, public.messages,
  public.event_log to service_role;

-- channel_sessions: todos os membros veem o número (a inbox mostra por qual número veio);
-- só admin cria/altera. Segredos nunca legíveis por authenticated.
grant select (id, organization_id, provider, name, external_name, phone_e164, profile_name, status, status_detail,
              status_changed_at, last_event_at, entry_pipeline_id, entry_stage_id, create_lead_on_new_conversation,
              archived_at, created_by, created_at, updated_at)
  on public.channel_sessions to authenticated;
grant insert (organization_id, provider, name, webhook_secret_enc, entry_pipeline_id, entry_stage_id,
              create_lead_on_new_conversation, created_by)
  on public.channel_sessions to authenticated;
grant update (name, entry_pipeline_id, entry_stage_id, create_lead_on_new_conversation, archived_at)
  on public.channel_sessions to authenticated;
create policy channel_sessions_select on public.channel_sessions for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy channel_sessions_insert on public.channel_sessions for insert to authenticated
  with check (app.has_role(organization_id, 'admin') and created_by = auth.uid());
create policy channel_sessions_update on public.channel_sessions for update to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));

-- contact_identities: seguem o contato; quem escreve é o worker.
grant select on public.contact_identities to authenticated;
create policy contact_identities_select on public.contact_identities for select to authenticated
  using (exists (select 1 from public.contacts c where c.id = contact_identities.contact_id));

-- conversations: carteira (ADR 0009). O atendente vê as atribuídas a ele, as sem
-- responsável de contatos que ele vê e as dos contatos dele.
create or replace function app.conversation_visible(p_org uuid, p_assignee_kind public.assignee_kind,
                                                    p_assignee uuid, p_contact uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_org = any ((select app.crm_full_org_ids())::uuid[])
      or (p_org = any ((select app.user_org_ids())::uuid[])
          and (p_assignee = (select auth.uid())
               or (p_assignee_kind is null and exists (select 1 from public.contacts c where c.id = p_contact))
               or exists (select 1 from public.contacts c
                           where c.id = p_contact and c.owner_user_id = (select auth.uid()))))
$$;
grant execute on function app.conversation_visible(uuid, public.assignee_kind, uuid, uuid) to authenticated, service_role;

grant select on public.conversations to authenticated;
grant insert (organization_id, channel_session_id, contact_id, assignee_kind, assignee_user_id)
  on public.conversations to authenticated;
grant update (status, assignee_kind, assignee_user_id, unread_count, snooze_until, tags)
  on public.conversations to authenticated;
create policy conversations_select on public.conversations for select to authenticated
  using (app.conversation_visible(organization_id, assignee_kind, assignee_user_id, contact_id));
create policy conversations_insert on public.conversations for insert to authenticated with check (
  app.has_role(organization_id, 'agent')
  and exists (select 1 from public.contacts c where c.id = conversations.contact_id)
  and (assignee_user_id is null or assignee_user_id = auth.uid() or app.has_role(organization_id, 'manager'))
);
-- Atendente: muda status, assume para si ou devolve para a fila. Atribuir a outra
-- pessoa é de gerente (transferência completa na Fase 3b).
create policy conversations_update on public.conversations for update to authenticated
  using (app.has_role(organization_id, 'agent')
         and app.conversation_visible(organization_id, assignee_kind, assignee_user_id, contact_id))
  with check (
    app.has_role(organization_id, 'manager')
    or (app.has_role(organization_id, 'agent')
        and (assignee_user_id is null or assignee_user_id = auth.uid()) and assignee_kind is distinct from 'ai_agent')
  );

-- messages: visíveis se a conversa é visível. Atendente+ envia (status 'queued');
-- o resto do ciclo (sent/delivered/read) é do worker.
grant select on public.messages to authenticated;
grant insert (organization_id, conversation_id, channel_session_id, direction, type, body, media_status, media_path,
              media_mime, media_size, media_filename, status, sent_via, sent_by, reply_to_id)
  on public.messages to authenticated;
create policy messages_select on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = messages.conversation_id));
create policy messages_insert on public.messages for insert to authenticated with check (
  app.has_role(organization_id, 'agent')
  and direction = 'out' and status = 'queued' and sent_via = 'user' and sent_by = auth.uid()
  and media_status in ('none', 'ready')
  and exists (select 1 from public.conversations c where c.id = messages.conversation_id)
);

-- event_log: admin consulta (diagnóstico); só o servidor escreve.
grant select on public.event_log to authenticated;
create policy event_log_select on public.event_log for select to authenticated
  using (app.has_role(organization_id, 'admin'));
