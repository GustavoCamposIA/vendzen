-- Fase 5c · LGPD: solicitações do titular (exportar, apagar, corrigir) com aprovação,
-- executadas no worker (ADR 0024).
--
-- - `lgpd_requests`: registro, prazo de 15 dias (art. 19), decisão e recibo.
-- - Aprovar/recusar/concluir só por RPC (gerente para cima); aprovar enfileira o job.
-- - `app.erase_contact`: a cascata do banco (o worker apaga antes os arquivos do Storage).
-- - Durante o apagamento (`app.lgpd_erasure = on`) a auditoria registra só QUAIS campos
--   mudaram, sem copiar o valor antigo, e nenhum evento de automação é gerado.

alter type public.media_status add value if not exists 'erased';

alter table public.contacts add column erased_at timestamptz;
grant select (erased_at) on public.contacts to authenticated;

-- -----------------------------------------------------------------------------
-- Solicitações
-- -----------------------------------------------------------------------------

create table public.lgpd_requests (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id uuid not null,
  kind text not null check (kind in ('exportar', 'apagar', 'corrigir')),
  channel text not null default 'outro' check (channel in ('whatsapp', 'email', 'telefone', 'presencial', 'outro')),
  description text check (char_length(description) <= 2000),
  status text not null default 'aberta'
    check (status in ('aberta', 'aprovada', 'executando', 'concluida', 'recusada', 'erro')),
  requested_by uuid references auth.users (id) on delete set null,
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  refusal_reason text check (char_length(refusal_reason) <= 1000),
  completion_note text check (char_length(completion_note) <= 2000),
  due_at timestamptz not null default (now() + interval '15 days'),
  completed_at timestamptz,
  -- Recibo do apagamento (contagens por tabela) ou dados da exportação. Nunca conteúdo pessoal.
  result jsonb not null default '{}',
  export_path text,
  export_expires_at timestamptz,
  error text check (char_length(error) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade
);
create index on public.lgpd_requests (organization_id, created_at desc);
create index on public.lgpd_requests (contact_id);
-- Um pedido em andamento por contato e tipo.
create unique index lgpd_requests_one_open on public.lgpd_requests (contact_id, kind)
  where status in ('aberta', 'aprovada', 'executando');

create trigger touch_updated_at before update on public.lgpd_requests
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.lgpd_requests
  for each row execute function app.audit_row();
create trigger signal_lgpd after insert or update on public.lgpd_requests
  for each row execute function app.signal_row('lgpd');

alter table public.lgpd_requests enable row level security;
grant all on public.lgpd_requests to service_role;
grant select (id, organization_id, contact_id, kind, channel, description, status, requested_by, decided_by, decided_at,
              refusal_reason, completion_note, due_at, completed_at, result, export_expires_at, error, created_at, updated_at)
  on public.lgpd_requests to authenticated;
grant insert (organization_id, contact_id, kind, channel, description, requested_by)
  on public.lgpd_requests to authenticated;

create policy lgpd_requests_select on public.lgpd_requests for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy lgpd_requests_insert on public.lgpd_requests for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and requested_by = (select auth.uid()) and status = 'aberta');

-- Aprovar (enfileira o job) ou recusar (motivo obrigatório). Pedido de correção não tem job:
-- a equipe corrige o contato e conclui com `complete_lgpd_request`.
create or replace function public.decide_lgpd_request(p_id uuid, p_approve boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r public.lgpd_requests;
begin
  select * into r from public.lgpd_requests where id = p_id for update;
  if r.id is null or not app.has_role(r.organization_id, 'manager') then
    raise exception 'Solicitação não encontrada' using errcode = 'P0002';
  end if;
  if r.status <> 'aberta' then
    raise exception 'Esta solicitação já foi decidida.' using errcode = 'P0001', hint = 'validation';
  end if;
  if not p_approve then
    if char_length(trim(coalesce(p_reason, ''))) < 3 then
      raise exception 'Diga o motivo da recusa.' using errcode = 'P0001', hint = 'validation';
    end if;
    update public.lgpd_requests
       set status = 'recusada', refusal_reason = left(trim(p_reason), 1000), decided_by = auth.uid(), decided_at = now(),
           completed_at = now()
     where id = r.id;
    return;
  end if;
  if r.kind = 'corrigir' then
    raise exception 'Pedido de correção: corrija o contato e conclua a solicitação.' using errcode = 'P0001', hint = 'validation';
  end if;
  update public.lgpd_requests set status = 'aprovada', decided_by = auth.uid(), decided_at = now() where id = r.id;
  perform app.enqueue_job(r.organization_id, case r.kind when 'apagar' then 'lgpd.erase' else 'lgpd.export' end,
                          jsonb_build_object('request_id', r.id), 'lgpd:' || r.id);
end $$;

create or replace function public.complete_lgpd_request(p_id uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r public.lgpd_requests;
begin
  select * into r from public.lgpd_requests where id = p_id for update;
  if r.id is null or not app.has_role(r.organization_id, 'manager') then
    raise exception 'Solicitação não encontrada' using errcode = 'P0002';
  end if;
  if r.kind <> 'corrigir' or r.status <> 'aberta' then
    raise exception 'Só um pedido de correção em aberto é concluído na mão.' using errcode = 'P0001', hint = 'validation';
  end if;
  if char_length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'Diga o que foi corrigido.' using errcode = 'P0001', hint = 'validation';
  end if;
  update public.lgpd_requests
     set status = 'concluida', completion_note = left(trim(p_note), 2000), decided_by = auth.uid(), decided_at = now(),
         completed_at = now()
   where id = r.id;
end $$;

revoke execute on function public.decide_lgpd_request(uuid, boolean, text) from public;
revoke execute on function public.complete_lgpd_request(uuid, text) from public;
grant execute on function public.decide_lgpd_request(uuid, boolean, text) to authenticated, service_role;
grant execute on function public.complete_lgpd_request(uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Auditoria durante o apagamento: registra quais campos mudaram, sem o valor antigo
-- (a auditoria já existente fica intacta — decisão do dono, ADR 0024).
-- -----------------------------------------------------------------------------

create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
  org uuid;
  d jsonb;
  actor_kind_setting text := nullif(current_setting('app.actor_kind', true), '');
  erasing boolean := coalesce(current_setting('app.lgpd_erasure', true), '') = 'on';
begin
  org := case when tg_table_name = 'organizations' then (rec ->> 'id')::uuid
              else (rec ->> 'organization_id')::uuid end;

  if tg_op = 'INSERT' then
    d := app.audit_redact(to_jsonb(new));
  elsif tg_op = 'DELETE' then
    d := case when erasing then '{"lgpd":"apagado"}'::jsonb else app.audit_redact(to_jsonb(old)) end;
  else
    select coalesce(jsonb_object_agg(n.key, case when erasing then '"[apagado – LGPD]"'::jsonb
                                                 else jsonb_build_array(o.value, n.value) end), '{}')
      into d
      from jsonb_each(app.audit_redact(to_jsonb(new))) n
      join jsonb_each(app.audit_redact(to_jsonb(old))) o using (key)
     where n.value is distinct from o.value and n.key <> 'updated_at';
    if d = '{}'::jsonb then
      return null; -- nada mudou de fato
    end if;
  end if;

  insert into public.audit_log (organization_id, actor_kind, actor_id, action, entity, entity_id, diff, request_id)
  values (
    org,
    coalesce(actor_kind_setting::public.actor_kind,
             case when auth.uid() is not null then 'user' else 'system' end::public.actor_kind),
    coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, auth.uid()),
    lower(tg_op),
    tg_table_name,
    (rec ->> 'id')::uuid,
    d,
    nullif(current_setting('app.request_id', true), '')
  );
  return null;
end $$;

-- Nenhuma automação dispara por causa do apagamento (ex.: "tag removida").
create or replace function app.emit_domain_event(p_org uuid, p_kind text, p_contact uuid default null,
                                                 p_lead uuid default null, p_conversation uuid default null,
                                                 p_message uuid default null, p_capture uuid default null,
                                                 p_data jsonb default '{}', p_rule uuid default null,
                                                 p_dedupe text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  eid uuid;
begin
  if coalesce(current_setting('app.lgpd_erasure', true), '') = 'on' then
    return null;
  end if;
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

-- A linha do tempo do lead continua append-only, exceto para o apagamento LGPD tirar o
-- trecho de texto (excerpt/note/file_name) dos eventos do titular.
create or replace function app.timeline_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.leads where id = old.lead_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and coalesce(current_setting('app.lgpd_erasure', true), '') = 'on'
     and new.id = old.id and new.lead_id = old.lead_id and new.kind = old.kind and new.occurred_at = old.occurred_at then
    return new;
  end if;
  raise exception '% é append-only', tg_table_name using errcode = 'P0001', hint = 'append_only';
end $$;

-- -----------------------------------------------------------------------------
-- Apagamento em cascata (só o worker chama; os arquivos do Storage saem antes, no worker)
-- -----------------------------------------------------------------------------

-- Arquivos do titular no Storage: mídia das conversas e anexos dos leads dele.
create or replace function app.contact_storage_paths(p_org uuid, p_contact uuid)
returns table (bucket text, path text) language sql stable security definer set search_path = '' as $$
  with ids as (
    select c.id from public.contacts c
     where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact)
  )
  select 'media', m.media_path from public.messages m
    join public.conversations cv on cv.id = m.conversation_id
   where m.organization_id = p_org and cv.organization_id = p_org and cv.contact_id in (select id from ids)
     and m.media_path is not null
  union all
  select 'attachments', a.storage_path from public.lead_attachments a
    join public.leads l on l.id = a.lead_id
   where a.organization_id = p_org and l.organization_id = p_org and l.contact_id in (select id from ids)
$$;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ids uuid[];
  convs uuid[];
  leads uuid[];
  runs uuid[];
  chats text[];
  names text[];
  n int;
  receipt jsonb := '{}';
  removed constant text := '[removido – LGPD]';
  msg_erased constant text := 'Mensagem apagada (LGPD)';
begin
  if not exists (select 1 from public.contacts where organization_id = p_org and id = p_contact) then
    raise exception 'Contato não encontrado' using errcode = 'P0002';
  end if;
  perform set_config('app.lgpd_erasure', 'on', true);

  select array_agg(c.id), array_agg(c.name) filter (where char_length(trim(c.name)) >= 3 and c.anonymized_at is null)
    into ids, names
    from public.contacts c
   where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact);
  select coalesce(array_agg(id), '{}'), coalesce(array_agg(external_chat_id) filter (where external_chat_id is not null), '{}')
    into convs, chats
    from public.conversations where organization_id = p_org and contact_id = any (ids);
  select chats || coalesce(array_agg(external_id), '{}') into chats
    from public.contact_identities where organization_id = p_org and contact_id = any (ids);
  select coalesce(array_agg(id), '{}') into leads from public.leads where organization_id = p_org and contact_id = any (ids);
  select coalesce(array_agg(id), '{}') into runs from public.ai_agent_runs where organization_id = p_org and conversation_id = any (convs);
  names := coalesce(names, '{}');

  -- Mensagens: texto, mídia, reações e o id externo (traz o número). O que ainda estava
  -- na fila para o titular é cancelado (nada mais sai para ele).
  update public.messages
     set status = case when status in ('queued', 'held') then 'failed'::public.message_status else status end,
         held_reason = null,
         body = msg_erased,
         media_status = case when media_status = 'none' then 'none'::public.media_status else 'erased'::public.media_status end,
         media_path = null, media_filename = null, media_size = null,
         derived_text = null, reactions = '{}', external_id = null, reply_to_external_id = null,
         error = case when status in ('queued', 'held') then 'Cancelada: dados do titular apagados (LGPD).' end
   where organization_id = p_org and conversation_id = any (convs);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('mensagens', n);

  update public.conversations
     set external_chat_id = null, last_message_preview = msg_erased, last_handoff_reason = null
   where organization_id = p_org and id = any (convs);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('conversas', n);

  update public.conversation_notes set body = removed where organization_id = p_org and conversation_id = any (convs);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('notas_da_conversa', n);
  delete from public.conversation_drafts where organization_id = p_org and conversation_id = any (convs);
  update public.agent_cases set summary = removed where organization_id = p_org and conversation_id = any (convs);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('casos_da_ia', n);

  -- IA: o que ela leu, buscou e conferiu antes de responder.
  delete from public.agent_turn_traces where organization_id = p_org and run_id = any (runs);
  delete from public.before_send_traces where organization_id = p_org and run_id = any (runs);
  delete from public.knowledge_searches where organization_id = p_org and run_id = any (runs);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('buscas_da_ia', n);

  -- Leads: ficam (valor, etapa, funil são da empresa), sem o nome no título e sem texto livre.
  update public.leads l
     set title = coalesce((select left(regexp_replace(l.title, string_agg(regexp_replace(x, '([\\.\\^\\$\\*\\+\\?\\(\\)\\[\\]\\{\\}\\|])', '\\\1', 'g'), '|'), 'Contato anonimizado', 'gi'), 200)
                             from unnest(names) x), l.title),
         lost_reason_note = null,
         source_meta = l.source_meta - 'page_url'
   where l.organization_id = p_org and l.id = any (leads);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('leads', n);
  update public.lead_notes set body = removed where organization_id = p_org and lead_id = any (leads);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('notas_do_lead', n);
  update public.lead_activities set payload = payload - 'excerpt' - 'file_name' - 'note'
   where organization_id = p_org and lead_id = any (leads) and payload ?| array['excerpt', 'file_name', 'note'];
  delete from public.lead_attachments where organization_id = p_org and lead_id = any (leads);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('anexos', n);

  update public.tasks t
     set title = coalesce((select left(regexp_replace(t.title, string_agg(regexp_replace(x, '([\\.\\^\\$\\*\\+\\?\\(\\)\\[\\]\\{\\}\\|])', '\\\1', 'g'), '|'), 'Contato anonimizado', 'gi'), 200)
                             from unnest(names) x), t.title),
         description = ''
   where t.organization_id = p_org and (t.contact_id = any (ids) or t.lead_id = any (leads));
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('tarefas', n);

  -- Captação e eventos crus (corpo do formulário, webhooks do WhatsApp com o número).
  update public.webhook_lead_captures set fields = '{}', reason = null
   where organization_id = p_org and contact_id = any (ids);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('recebimentos', n);
  delete from public.event_log e
   where e.organization_id = p_org
     and (e.id in (select w.event_id from public.webhook_lead_captures w where w.organization_id = p_org and w.contact_id = any (ids))
          or (cardinality(chats) > 0 and e.source <> 'capture'
              and (e.payload -> 'payload' ->> 'from' = any (chats) or e.payload -> 'payload' ->> 'to' = any (chats)
                   or e.payload -> 'payload' ->> 'chatId' = any (chats))));
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('eventos_crus', n);
  update public.automation_run_steps s set result = '{}', error = null
   where s.organization_id = p_org
     and s.run_id in (select r.id from public.automation_runs r where r.organization_id = p_org and r.contact_id = any (ids));

  -- Identidades e telefones extras.
  delete from public.contact_identities where organization_id = p_org and contact_id = any (ids);
  delete from public.contact_phones where organization_id = p_org and contact_id = any (ids);

  -- O contato. O opt-out (só hash) fica, para o número continuar sem receber mensagens.
  update public.contacts
     set name = 'Contato anonimizado', phone_e164 = null, email = null, cpf_enc = null, cpf_hash = null,
         birth_date = null, address = '{}', custom_fields = '{}', tags = '{}', source_meta = '{}',
         consent = jsonb_build_object('lgpd', jsonb_build_object('apagado_em', now(), 'havia_consentimento', consent <> '{}'::jsonb)),
         blocked_reason = null, force_human = true,
         anonymized_at = coalesce(anonymized_at, now()), erased_at = now()
   where organization_id = p_org and id = any (ids);
  get diagnostics n = row_count; receipt := receipt || jsonb_build_object('contatos', n);

  perform set_config('app.lgpd_erasure', 'off', true);
  return receipt;
end $$;

revoke execute on function app.contact_storage_paths(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.contact_storage_paths(uuid, uuid) to service_role;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
