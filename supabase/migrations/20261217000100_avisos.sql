-- =============================================================================
-- Fase 10a — Avisos para a equipe (ADR 0035)
--
-- Cada pessoa recebe avisos (notifications) do que precisa dela: conversa atribuída,
-- IA que passou para humano e ninguém pegou, tarefa vencendo, reunião marcada, alerta
-- de IA, automação pausada por erros e a ação "Notificar a equipe" das automações.
-- Quem cria são triggers e o worker, sempre por app.notify (preferências e "não
-- repetir"). authenticated só lê os próprios avisos e marca como lido. O sinal de tempo
-- real leva só os ids e o destinatário; a rota SSE entrega só a ele.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Tabelas
-- -----------------------------------------------------------------------------

create table public.notifications (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('conversa', 'ia_passou', 'followup', 'tarefa', 'reuniao', 'alerta_ia',
                                     'automacao_pausada', 'automacao')),
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 500),
  link_kind text check (link_kind in ('conversation', 'lead', 'task', 'booking', 'contact', 'ai_usage', 'automation', 'followup')),
  link_id uuid,
  -- Contato de quem o aviso fala (cascata da LGPD); o link pode apontar para outra coisa.
  contact_id uuid,
  actor_kind public.actor_kind,
  -- Chave de "não repetir" explícita (tarefa e prazo, reunião e horário, passo da automação).
  dedupe_key text check (char_length(dedupe_key) <= 200),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete set null (contact_id),
  check ((link_kind is null) = (link_id is null))
);
create unique index notifications_dedupe on public.notifications (user_id, dedupe_key) where dedupe_key is not null;
create index on public.notifications (organization_id, user_id, created_at desc);
create index notifications_unread on public.notifications (organization_id, user_id) where read_at is null;
create index on public.notifications (organization_id, contact_id) where contact_id is not null;

-- Preferências por pessoa e empresa: tipos desligados, som e aviso do navegador.
create table public.notification_preferences (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  muted_kinds text[] not null default '{}'
    check (muted_kinds <@ array['conversa', 'ia_passou', 'followup', 'tarefa', 'reuniao', 'alerta_ia', 'automacao_pausada']::text[]),
  sound boolean not null default true,
  browser boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create trigger touch_updated_at before update on public.notification_preferences
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.notification_preferences
  for each row execute function app.audit_row();

-- -----------------------------------------------------------------------------
-- Criar avisos
-- -----------------------------------------------------------------------------

-- Primeiro nome para os textos (o aviso não copia o nome completo do contato).
create or replace function app.first_name(p_name text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(split_part(btrim(coalesce(p_name, '')), ' ', 1), ''), 'contato')
$$;

-- Um aviso para uma pessoa. Devolve o id, ou null quando não criou: pessoa fora da
-- empresa, tipo desligado por ela (salvo p_force), repetido em 10 min (mesmo tipo e
-- assunto, quando não há p_dedupe) ou mesma p_dedupe.
create or replace function app.notify(
  p_org uuid, p_user uuid, p_kind text, p_title text, p_body text default '',
  p_link_kind text default null, p_link_id uuid default null, p_contact uuid default null,
  p_dedupe text default null, p_force boolean default false
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if p_org is null or p_user is null then
    return null;
  end if;
  if not exists (select 1 from public.organization_members m
                  where m.organization_id = p_org and m.user_id = p_user and m.status = 'active') then
    return null;
  end if;
  if not p_force and exists (select 1 from public.notification_preferences np
                              where np.organization_id = p_org and np.user_id = p_user
                                and p_kind = any (np.muted_kinds)) then
    return null;
  end if;
  if p_dedupe is null and p_link_id is not null and exists (
       select 1 from public.notifications n
        where n.organization_id = p_org and n.user_id = p_user and n.kind = p_kind and n.link_id = p_link_id
          and n.created_at > now() - interval '10 minutes') then
    return null;
  end if;
  insert into public.notifications (organization_id, user_id, kind, title, body, link_kind, link_id, contact_id,
                                    actor_kind, dedupe_key)
  values (p_org, p_user, p_kind, left(coalesce(nullif(btrim(p_title), ''), 'Aviso'), 200), left(coalesce(p_body, ''), 500),
          case when p_link_id is not null then p_link_kind end, case when p_link_kind is not null then p_link_id end,
          p_contact, nullif(current_setting('app.actor_kind', true), '')::public.actor_kind, p_dedupe)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;
  return v_id;
end $$;

-- Gerentes e admins ativos da empresa.
create or replace function app.notify_managers(
  p_org uuid, p_kind text, p_title text, p_body text, p_link_kind text, p_link_id uuid, p_dedupe_prefix text
) returns int
language plpgsql security definer set search_path = '' as $$
declare
  u uuid;
  n int := 0;
begin
  for u in select m.user_id from public.organization_members m
            where m.organization_id = p_org and m.status = 'active' and m.role in ('manager', 'admin') loop
    if app.notify(p_org, u, p_kind, p_title, p_body, p_link_kind, p_link_id, null,
                  case when p_dedupe_prefix is not null then p_dedupe_prefix || ':' || u end) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Tempo real: só ids e o destinatário (a rota SSE entrega só a ele).
create or replace function app.signal_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.emit_signal(new.organization_id, 'notification', new.id, jsonb_build_object('user', new.user_id));
  return null;
end $$;

create trigger signal_notification after insert or update of read_at on public.notifications
  for each row execute function app.signal_notification();

-- -----------------------------------------------------------------------------
-- De onde vêm os avisos
-- -----------------------------------------------------------------------------

-- Conversa atribuída a uma pessoa (por outra pessoa, rodízio, IA, automação ou token).
-- Quem se atribui a si mesmo não recebe aviso.
create or replace function app.notify_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid;
  v_name text;
begin
  if new.to_kind is distinct from 'user' or new.to_user_id is null then
    return null;
  end if;
  if new.actor_kind = 'user' and new.actor_id = new.to_user_id then
    return null;
  end if;
  select c.id, c.name into v_contact, v_name
    from public.conversations cv join public.contacts c on c.id = cv.contact_id
   where cv.organization_id = new.organization_id and cv.id = new.conversation_id;
  perform app.notify(new.organization_id, new.to_user_id, 'conversa',
                     'Conversa com ' || app.first_name(v_name) || ' atribuída a você',
                     coalesce(new.reason, ''), 'conversation', new.conversation_id, v_contact);
  return null;
end $$;

create trigger notify_assignment after insert on public.assignment_events
  for each row execute function app.notify_assignment();

-- A IA passou para humano: 2 min depois o worker confere se alguém pegou
-- (app.notify_unclaimed_handoff). Quem o rodízio escolher já recebe o "atribuída".
create or replace function app.handoff_enqueue_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.enqueue_job(new.organization_id, 'notification.handoff', jsonb_build_object('case_id', new.id),
                          'notification.handoff:' || new.id, now() + interval '2 minutes');
  return null;
end $$;

create trigger handoff_enqueue_notice after insert on public.agent_cases
  for each row execute function app.handoff_enqueue_notice();

create or replace function app.notify_unclaimed_handoff(p_org uuid, p_case uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  k public.agent_cases;
  cv public.conversations;
  v_name text;
  v_title text;
  u uuid;
  n int := 0;
begin
  select * into k from public.agent_cases where organization_id = p_org and id = p_case;
  if k.id is null or k.status <> 'open' then
    return 0;
  end if;
  select * into cv from public.conversations where organization_id = p_org and id = k.conversation_id;
  if cv.id is null or cv.assignee_kind is not null or cv.status not in ('open', 'pending') then
    return 0;
  end if;
  select c.name into v_name from public.contacts c where c.organization_id = p_org and c.id = cv.contact_id;
  v_title := 'A IA passou ' || app.first_name(v_name) || ' para humano e ninguém pegou';
  -- Supervisores do setor da conversa; sem supervisor, gerentes e admins.
  for u in select sm.user_id from public.sector_members sm
             join public.organization_members m on m.organization_id = sm.organization_id and m.user_id = sm.user_id
            where sm.organization_id = p_org and sm.sector_id = cv.sector_id and sm.is_supervisor and m.status = 'active' loop
    if app.notify(p_org, u, 'ia_passou', v_title, k.reason, 'conversation', cv.id, cv.contact_id,
                  'ia_passou:' || k.id || ':' || u) is not null then
      n := n + 1;
    end if;
  end loop;
  if n = 0 and not exists (select 1 from public.sector_members sm
                            where sm.organization_id = p_org and sm.sector_id = cv.sector_id and sm.is_supervisor) then
    for u in select m.user_id from public.organization_members m
              where m.organization_id = p_org and m.status = 'active' and m.role in ('manager', 'admin') loop
      if app.notify(p_org, u, 'ia_passou', v_title, k.reason, 'conversation', cv.id, cv.contact_id,
                    'ia_passou:' || k.id || ':' || u) is not null then
        n := n + 1;
      end if;
    end loop;
  end if;
  return n;
end $$;

-- Reunião marcada, remarcada ou cancelada: avisa quem atende, salvo quando foi ela mesma.
create or replace function app.notify_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_when text;
  v_title text;
begin
  if new.notify_pending is null then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.starts_at is not distinct from old.starts_at then
    return null;
  end if;
  if app.actor_user_id_now() is not distinct from new.host_user_id then
    return null;
  end if;
  select o.timezone into v_tz from public.organizations o where o.id = new.organization_id;
  v_when := to_char(new.starts_at at time zone coalesce(v_tz, 'America/Sao_Paulo'), 'DD/MM "às" HH24:MI');
  v_title := case new.notify_pending
               when 'confirmacao' then 'Reunião marcada com '
               when 'remarcacao' then 'Reunião remarcada com '
               else 'Reunião cancelada com ' end
             || app.first_name(new.invitee_name) || ': ' || v_when;
  perform app.notify(new.organization_id, new.host_user_id, 'reuniao', v_title,
                     new.title || case new.source when 'ai_agent' then ' · marcada pelo agente de IA'
                                                  when 'pagina' then ' · pela página de agendamento' else '' end,
                     'booking', new.id, new.contact_id,
                     'reuniao:' || new.id || ':' || new.notify_pending || ':' || extract(epoch from new.starts_at)::bigint);
  return null;
end $$;

create trigger notify_booking after insert or update of status, starts_at, ends_at on public.bookings
  for each row execute function app.notify_booking();

-- Alerta da IA (orçamento, chave, provedor): gerentes e admins.
create or replace function app.notify_ai_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.notify_managers(new.organization_id, 'alerta_ia',
                              case new.kind
                                when 'budget_warning' then 'Orçamento de IA perto do limite'
                                when 'budget_exceeded' then 'Orçamento de IA estourado: o agente parou'
                                when 'credential_invalid' then 'A chave de IA foi recusada'
                                else 'Falha no provedor de IA' end,
                              new.message, 'ai_usage', new.id, 'alerta_ia:' || new.id);
  return null;
end $$;

create trigger notify_ai_alert after insert on public.ai_alerts
  for each row execute function app.notify_ai_alert();

-- Automação pausada por erros: gerentes e admins.
create or replace function app.notify_rule_paused() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pausada_por_erro' and old.status is distinct from 'pausada_por_erro' then
    perform app.notify_managers(new.organization_id, 'automacao_pausada',
                                'A automação "' || left(new.name, 80) || '" parou por erros',
                                'Ela falhou 20 vezes seguidas. Corrija e ative de novo.', 'automation', new.id,
                                'automacao_pausada:' || new.id || ':' || extract(epoch from now())::bigint);
  end if;
  return null;
end $$;

create trigger notify_rule_paused after update of status on public.automation_rules
  for each row execute function app.notify_rule_paused();

-- Tarefas: vence em até 1 h e venceu (nas últimas 24 h). Roda pelo job notification.sweep
-- (a cada minuto); a chave leva o prazo, então mudar o prazo avisa de novo.
create or replace function app.notification_sweep(p_limit int default 500) returns int
language plpgsql security definer set search_path = '' as $$
declare
  t record;
  v_tz text;
  n int := 0;
begin
  for t in select tk.id, tk.organization_id, tk.title, tk.due_at, tk.assignee_user_id, tk.contact_id,
                  (tk.due_at <= now()) as overdue, o.timezone
             from public.tasks tk join public.organizations o on o.id = tk.organization_id
            where tk.status = 'open' and tk.assignee_user_id is not null
              and tk.due_at between now() - interval '24 hours' and now() + interval '1 hour'
              and not exists (select 1 from public.notifications nn
                               where nn.user_id = tk.assignee_user_id
                                 and nn.dedupe_key = case when tk.due_at <= now() then 'tarefa_venceu:' else 'tarefa_vence:' end
                                                     || tk.id || ':' || extract(epoch from tk.due_at)::bigint)
            order by tk.due_at
            limit p_limit loop
    v_tz := coalesce(t.timezone, 'America/Sao_Paulo');
    if app.notify(t.organization_id, t.assignee_user_id, 'tarefa',
                  case when t.overdue then 'Tarefa vencida: ' else 'Tarefa vence às '
                         || to_char(t.due_at at time zone v_tz, 'HH24:MI') || ': ' end || left(t.title, 150),
                  '', 'task', t.id, t.contact_id,
                  case when t.overdue then 'tarefa_venceu:' else 'tarefa_vence:' end
                    || t.id || ':' || extract(epoch from t.due_at)::bigint) is not null then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Retenção: lidos 90 dias, não lidos 180 dias.
create or replace function app.notification_cleanup() returns int
language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  delete from public.notifications
   where (read_at is not null and created_at < now() - interval '90 days')
      or created_at < now() - interval '180 days';
  get diagnostics n = row_count;
  return n;
end $$;

-- -----------------------------------------------------------------------------
-- RLS + grants
-- -----------------------------------------------------------------------------

alter table public.notifications enable row level security;
alter table public.notification_preferences enable row level security;
grant all on public.notifications, public.notification_preferences to service_role;

-- Avisos: cada pessoa vê os próprios e só marca como lido. Ninguém insere pela tela.
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
create policy notifications_select on public.notifications for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()));
create policy notifications_update on public.notifications for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()));

grant select on public.notification_preferences to authenticated;
grant insert (organization_id, user_id, muted_kinds, sound, browser) on public.notification_preferences to authenticated;
grant update (muted_kinds, sound, browser) on public.notification_preferences to authenticated;
create policy notification_preferences_select on public.notification_preferences for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()));
create policy notification_preferences_insert on public.notification_preferences for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()));
create policy notification_preferences_update on public.notification_preferences for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and user_id = (select auth.uid()));

revoke execute on function app.notify(uuid, uuid, text, text, text, text, uuid, uuid, text, boolean) from public;
revoke execute on function app.notify_managers(uuid, text, text, text, text, uuid, text) from public;
revoke execute on function app.notify_unclaimed_handoff(uuid, uuid) from public;
revoke execute on function app.notification_sweep(int) from public;
revoke execute on function app.notification_cleanup() from public;
grant execute on function app.notify(uuid, uuid, text, text, text, text, uuid, uuid, text, boolean) to service_role;
grant execute on function app.notify_unclaimed_handoff(uuid, uuid) to service_role;
grant execute on function app.notification_sweep(int) to service_role;
grant execute on function app.notification_cleanup() to service_role;

-- -----------------------------------------------------------------------------
-- LGPD: avisos que falam do titular perdem o texto (podem ter o nome dele).
-- -----------------------------------------------------------------------------

alter function app.erase_contact(uuid, uuid) rename to erase_contact_agenda;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  update public.notifications nt
     set title = '[apagado – LGPD]', body = ''
   where nt.organization_id = p_org
     and nt.contact_id in (select c.id from public.contacts c
                            where c.organization_id = p_org and (c.id = p_contact or c.merged_into = p_contact));
  get diagnostics n = row_count;
  receipt := app.erase_contact_agenda(p_org, p_contact);
  return receipt || jsonb_build_object('avisos', n);
end $$;

revoke execute on function app.erase_contact_agenda(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
