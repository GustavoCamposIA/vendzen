-- =============================================================================
-- Fase 11a · Passagem entre agentes de IA (ADR 0038)
--
-- 1. A versão do agente escolhe para quais colegas ele pode passar a conversa
--    (`transfer_agent_ids`, imutável depois de publicada, como as fontes e a agenda).
-- 2. Os eventos de atribuição guardam de qual agente e para qual agente a conversa foi.
-- 3. `agent_transfers`: cada passagem, com motivo e resumo para o colega que recebe.
-- 4. `app.transfer_to_agent`: a única troca de agente feita pelo worker (confere o dono atual
--    e o colega, grava o evento com o motivo).
-- 5. LGPD: o apagamento do titular limpa motivo e resumo das passagens.
--
-- Compatível com o código anterior: colunas novas com padrão, tabela nova, funções novas e um
-- valor de enum só adicionado.
-- =============================================================================

alter type public.ai_run_status add value if not exists 'transferred';

-- -----------------------------------------------------------------------------
-- 1. Equipe na versão do agente
-- -----------------------------------------------------------------------------

alter table public.ai_agent_versions add column transfer_agent_ids uuid[] not null default '{}'
  check (cardinality(transfer_agent_ids) <= 20);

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
          new.booking_event_type_id, new.transfer_agent_ids)
       is distinct from (old.system_prompt, old.model, old.effort, old.tools, old.guardrails, old.agent_id, old.knowledge_source_ids,
                         old.booking_event_type_id, old.transfer_agent_ids) then
    raise exception 'Versão já publicada não pode ser alterada: crie uma nova.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

-- Colegas: agentes da mesma empresa, sem repetir e sem o próprio agente.
create or replace function app.ai_version_team_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if cardinality(new.transfer_agent_ids) = 0 then
    return new;
  end if;
  if new.agent_id = any (new.transfer_agent_ids) then
    raise exception 'O agente não pode passar a conversa para ele mesmo.' using errcode = 'P0001', hint = 'validation';
  end if;
  if (select count(distinct x) from unnest(new.transfer_agent_ids) x) <> cardinality(new.transfer_agent_ids)
     or (select count(*) from public.ai_agents a
          where a.organization_id = new.organization_id and a.id = any (new.transfer_agent_ids))
        <> cardinality(new.transfer_agent_ids) then
    raise exception 'Algum colega escolhido não existe nesta empresa.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

create trigger ai_version_team_check before insert or update of transfer_agent_ids on public.ai_agent_versions
  for each row execute function app.ai_version_team_check();

grant insert (transfer_agent_ids), update (transfer_agent_ids) on public.ai_agent_versions to authenticated;

-- -----------------------------------------------------------------------------
-- 2. Eventos de atribuição com o agente de origem e o de destino
-- -----------------------------------------------------------------------------

alter table public.assignment_events
  add column from_agent_id uuid,
  add column to_agent_id uuid,
  add foreign key (organization_id, from_agent_id) references public.ai_agents (organization_id, id) on delete set null (from_agent_id),
  add foreign key (organization_id, to_agent_id) references public.ai_agents (organization_id, id) on delete set null (to_agent_id);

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

  insert into public.assignment_events (organization_id, conversation_id, from_kind, from_user_id, from_sector_id, from_agent_id,
                                        to_kind, to_user_id, to_sector_id, to_agent_id, actor_kind, actor_id, reason)
  values (new.organization_id, new.id,
          case when tg_op = 'UPDATE' then old.assignee_kind end,
          case when tg_op = 'UPDATE' then old.assignee_user_id end,
          case when tg_op = 'UPDATE' then old.sector_id end,
          case when tg_op = 'UPDATE' then old.assignee_agent_id end,
          new.assignee_kind, new.assignee_user_id, new.sector_id, new.assignee_agent_id,
          coalesce(actor_kind_setting::public.actor_kind,
                   case when auth.uid() is not null then 'user' else 'system' end::public.actor_kind),
          coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, auth.uid()),
          nullif(current_setting('app.assignment_reason', true), ''));
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Passagens entre agentes
-- -----------------------------------------------------------------------------

create table public.agent_transfers (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id uuid not null,
  from_agent_id uuid,
  to_agent_id uuid,
  run_id uuid,
  reason text not null check (char_length(reason) between 1 and 500),
  summary text not null default '' check (char_length(summary) <= 1500),
  created_at timestamptz not null default now(),
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, from_agent_id) references public.ai_agents (organization_id, id) on delete set null (from_agent_id),
  foreign key (organization_id, to_agent_id) references public.ai_agents (organization_id, id) on delete set null (to_agent_id),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete set null (run_id),
  check (from_agent_id is distinct from to_agent_id or from_agent_id is null)
);
create index on public.agent_transfers (conversation_id, created_at desc);

alter table public.agent_transfers enable row level security;
grant all on public.agent_transfers to service_role;
grant select on public.agent_transfers to authenticated;
create policy agent_transfers_select on public.agent_transfers for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = agent_transfers.conversation_id));

create trigger audit_row after insert or update or delete on public.agent_transfers
  for each row execute function app.audit_row();
create trigger signal_transfer after insert on public.agent_transfers
  for each row execute function app.signal_conversation_child();

-- -----------------------------------------------------------------------------
-- 4. Troca de agente (worker, service role)
-- -----------------------------------------------------------------------------

-- Passa a conversa do agente `p_from` para o `p_to`. Devolve falso, sem mudar nada, se a
-- conversa não está mais com `p_from` (alguém assumiu) ou se o colega não pode atender
-- (pausado, sem versão publicada, de outra empresa, contato "IA nunca responde").
-- O evento de atribuição sai pelo trigger, com o motivo e o ator da transação.
create or replace function app.transfer_to_agent(p_org uuid, p_conversation uuid, p_from uuid, p_to uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
begin
  select * into c from public.conversations
   where organization_id = p_org and id = p_conversation for update;
  if c.id is null or c.assignee_kind is distinct from 'ai_agent' or c.assignee_agent_id is distinct from p_from
     or p_from is not distinct from p_to then
    return false;
  end if;
  if not exists (select 1 from public.ai_agents a
                  where a.organization_id = p_org and a.id = p_to
                    and a.status = 'active' and a.published_version_id is not null) then
    return false;
  end if;
  if exists (select 1 from public.contacts ct where ct.id = c.contact_id and ct.force_human) then
    return false;
  end if;

  perform set_config('app.assignment_reason', left(coalesce(nullif(btrim(p_reason), ''), 'Passou para um colega'), 500), true);
  update public.conversations set assignee_agent_id = p_to, bot_silenced_until = null where id = c.id;
  perform set_config('app.assignment_reason', '', true);
  return true;
end $$;

revoke execute on function app.transfer_to_agent(uuid, uuid, uuid, uuid, text) from public;
grant execute on function app.transfer_to_agent(uuid, uuid, uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 5. LGPD: motivo e resumo das passagens entram no apagamento (padrão do 10a)
-- -----------------------------------------------------------------------------

alter function app.erase_contact(uuid, uuid) rename to erase_contact_followup;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  update public.agent_transfers t set reason = '[apagado – LGPD]', summary = ''
   where t.organization_id = p_org
     and t.conversation_id in (select cv.id from public.conversations cv
                                where cv.organization_id = p_org
                                  and cv.contact_id in (select c.id from public.contacts c
                                                         where c.organization_id = p_org
                                                           and (c.id = p_contact or c.merged_into = p_contact)));
  get diagnostics n = row_count;
  receipt := app.erase_contact_followup(p_org, p_contact);
  return receipt || jsonb_build_object('passagens_entre_agentes', n);
end $$;

revoke execute on function app.erase_contact_followup(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
