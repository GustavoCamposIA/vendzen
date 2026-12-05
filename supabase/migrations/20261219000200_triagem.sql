-- Fase 11b — Triagem por número (ADR 0038).
--
-- 1. `ai_routers` + `ai_router_members`: a triagem lê a primeira mensagem e escolhe o agente.
--    Tem um agente reserva (responde quando não dá para saber e quando a triagem falha).
-- 2. `ai_router_decisions`: cada decisão, com motivo, certeza, se foi para o reserva e o custo.
-- 3. Número com agente padrão **ou** triagem (`channel_sessions.default_ai_router_id`).
-- 4. Conversa com "triagem pendente" (`routing_router_id`, `routing_attempts`): só o worker grava.
--    Sai da IA ou troca de agente → a marca some.
-- 5. `return_conversation_to_ai` (mesma assinatura): sem agente escolhido e com triagem no número,
--    a conversa volta para o reserva com a triagem pendente.
-- 6. LGPD: o motivo da decisão pode citar o cliente → entra no apagamento (padrão do 10a).
--
-- Compatível com o código anterior: colunas novas com default/nulas, função com a mesma assinatura.

-- -----------------------------------------------------------------------------
-- 1. Triagens e membros
-- -----------------------------------------------------------------------------

create table public.ai_routers (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  -- Nulo = o modelo barato do preset da chave de conversa (`mediaModel`), senão o do reserva.
  model text check (model is null or char_length(model) between 1 and 120),
  instructions text not null default '' check (char_length(instructions) <= 2000),
  fallback_agent_id uuid not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, fallback_agent_id) references public.ai_agents (organization_id, id)
);
create unique index ai_routers_name_unique on public.ai_routers (organization_id, lower(name)) where status <> 'archived';

create table public.ai_router_members (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  router_id uuid not null,
  agent_id uuid not null,
  created_at timestamptz not null default now(),
  unique (router_id, agent_id),
  foreign key (organization_id, router_id) references public.ai_routers (organization_id, id) on delete cascade,
  foreign key (organization_id, agent_id) references public.ai_agents (organization_id, id) on delete cascade
);
create index on public.ai_router_members (organization_id, agent_id);

-- Até 20 agentes por triagem (a lista vai inteira para o modelo).
create or replace function app.ai_router_members_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.ai_router_members m where m.router_id = new.router_id) > 20 then
    raise exception 'Uma triagem tem no máximo 20 agentes.' using errcode = 'P0001', hint = 'validation';
  end if;
  return null;
end $$;
create trigger ai_router_members_limit after insert on public.ai_router_members
  for each row execute function app.ai_router_members_limit();

create trigger touch_updated_at before update on public.ai_routers
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.ai_routers
  for each row execute function app.audit_row();
create trigger audit_row after insert or update or delete on public.ai_router_members
  for each row execute function app.audit_row();

-- -----------------------------------------------------------------------------
-- 2. Decisões
-- -----------------------------------------------------------------------------

create table public.ai_router_decisions (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  router_id uuid not null,
  conversation_id uuid not null,
  -- `escolheu`: um agente da lista; `nao_sabe`: o reserva responde e tenta de novo; `erro`: falha.
  outcome text not null check (outcome in ('escolheu', 'nao_sabe', 'erro')),
  chosen_agent_id uuid,
  fallback boolean not null,
  reason text not null default '' check (char_length(reason) <= 500),
  confidence text check (confidence in ('alta', 'media', 'baixa')),
  attempt smallint not null check (attempt between 1 and 10),
  -- Execução do turno que veio depois (preenchida pelo worker) e a chamada da triagem.
  run_id uuid,
  llm_call_id uuid,
  cost_usd_micros bigint not null default 0 check (cost_usd_micros >= 0),
  created_at timestamptz not null default now(),
  foreign key (organization_id, router_id) references public.ai_routers (organization_id, id) on delete cascade,
  foreign key (organization_id, conversation_id) references public.conversations (organization_id, id) on delete cascade,
  foreign key (organization_id, chosen_agent_id) references public.ai_agents (organization_id, id) on delete set null (chosen_agent_id),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete set null (run_id)
);
create index on public.ai_router_decisions (router_id, created_at desc);
create index on public.ai_router_decisions (conversation_id);

-- -----------------------------------------------------------------------------
-- 3. Número: agente padrão ou triagem, nunca os dois
-- -----------------------------------------------------------------------------

alter table public.channel_sessions
  add column default_ai_router_id uuid,
  add foreign key (organization_id, default_ai_router_id)
    references public.ai_routers (organization_id, id) on delete set null (default_ai_router_id),
  add constraint channel_sessions_agent_or_router check (num_nonnulls(default_ai_agent_id, default_ai_router_id) <= 1);
grant select (default_ai_router_id), update (default_ai_router_id) on public.channel_sessions to authenticated;

-- -----------------------------------------------------------------------------
-- 4. Conversa com triagem pendente (só o worker grava)
-- -----------------------------------------------------------------------------

alter table public.conversations
  add column routing_router_id uuid,
  add column routing_attempts smallint not null default 0 check (routing_attempts between 0 and 10),
  add foreign key (organization_id, routing_router_id)
    references public.ai_routers (organization_id, id) on delete set null (routing_router_id);

-- Saiu da IA ou mudou de agente por outro caminho que não a triagem → a marca some.
create or replace function app.conversation_routing_reset() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.routing_router_id is not null
     and (new.assignee_kind is distinct from 'ai_agent'
          or new.assignee_agent_id is distinct from old.assignee_agent_id) then
    new.routing_router_id := null;
    new.routing_attempts := 0;
  end if;
  return new;
end $$;
create trigger conversation_routing_reset before update of assignee_kind, assignee_agent_id on public.conversations
  for each row when (old.routing_router_id is not null)
  execute function app.conversation_routing_reset();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.ai_routers enable row level security;
alter table public.ai_router_members enable row level security;
alter table public.ai_router_decisions enable row level security;
grant all on public.ai_routers, public.ai_router_members, public.ai_router_decisions to service_role;

-- Triagens: todos os membros leem (nome no número e na inbox); gerente administra.
grant select, insert (organization_id, name, status, model, instructions, fallback_agent_id, created_by),
  update (name, status, model, instructions, fallback_agent_id)
  on public.ai_routers to authenticated;
create policy ai_routers_select on public.ai_routers for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy ai_routers_insert on public.ai_routers for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and created_by = auth.uid());
create policy ai_routers_update on public.ai_routers for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

grant select, insert (organization_id, router_id, agent_id), delete on public.ai_router_members to authenticated;
create policy ai_router_members_select on public.ai_router_members for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy ai_router_members_insert on public.ai_router_members for insert to authenticated
  with check (app.has_role(organization_id, 'manager'));
create policy ai_router_members_delete on public.ai_router_members for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Decisões: como as execuções (`ai.runs.view`, gerente+). Só o worker grava.
grant select on public.ai_router_decisions to authenticated;
create policy ai_router_decisions_select on public.ai_router_decisions for select to authenticated
  using (app.has_role(organization_id, 'manager'));

-- -----------------------------------------------------------------------------
-- 5. Troca de agente limpa a triagem pendente; devolver para a IA respeita a triagem
-- -----------------------------------------------------------------------------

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
  update public.conversations
     set assignee_agent_id = p_to, bot_silenced_until = null, routing_router_id = null, routing_attempts = 0
   where id = c.id;
  perform set_config('app.assignment_reason', '', true);
  return true;
end $$;

revoke execute on function app.transfer_to_agent(uuid, uuid, uuid, uuid, text) from public;
grant execute on function app.transfer_to_agent(uuid, uuid, uuid, uuid, text) to service_role;

create or replace function public.return_conversation_to_ai(p_conversation uuid, p_agent uuid default null,
                                                            p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
  agent public.ai_agents;
  router public.ai_routers;
  last_dir public.message_direction;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if c.id is null
     or not app.conversation_visible_v2(c.organization_id, c.assignee_kind, c.assignee_user_id, c.contact_id, c.sector_id) then
    raise exception 'Conversa não encontrada' using errcode = 'P0002';
  end if;
  if not app.has_role(c.organization_id, 'agent') then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  if c.assignee_kind = 'user' and c.assignee_user_id is distinct from auth.uid()
     and not app.has_role(c.organization_id, 'manager') then
    raise exception 'Só quem está com a conversa (ou um gerente) devolve para a IA.' using errcode = '42501';
  end if;
  if char_length(coalesce(p_reason, '')) > 500 then
    raise exception 'Motivo com mais de 500 caracteres.' using errcode = 'P0001', hint = 'validation';
  end if;

  -- Sem agente escolhido e com triagem ativa no número: volta para o reserva, com a triagem pendente.
  if p_agent is null then
    select r.* into router from public.ai_routers r
      join public.channel_sessions ch on ch.default_ai_router_id = r.id and ch.organization_id = r.organization_id
     where ch.id = c.channel_session_id and r.status = 'active';
  end if;

  select a.* into agent from public.ai_agents a
   where a.organization_id = c.organization_id
     and a.id = coalesce(p_agent, router.fallback_agent_id,
                         (select ch.default_ai_agent_id from public.channel_sessions ch where ch.id = c.channel_session_id));
  if agent.id is null then
    raise exception 'Este número não tem agente de IA. Escolha um agente.' using errcode = 'P0001', hint = 'validation';
  end if;
  if agent.status <> 'active' or agent.published_version_id is null then
    raise exception 'O agente precisa estar ativo e com uma versão publicada.' using errcode = 'P0001', hint = 'validation';
  end if;
  if exists (select 1 from public.contacts ct where ct.id = c.contact_id and ct.force_human) then
    raise exception 'Este contato está marcado como "IA nunca responde".' using errcode = 'P0001', hint = 'validation';
  end if;

  perform set_config('app.assignment_reason', coalesce(nullif(btrim(p_reason), ''), 'Devolvida para a IA'), true);
  update public.conversations set
    assignee_kind = 'ai_agent', assignee_agent_id = agent.id, assignee_user_id = null, bot_silenced_until = null
   where id = c.id;
  -- Depois da troca (o trigger limpa a marca quando o agente muda).
  if router.id is not null then
    update public.conversations set routing_router_id = router.id, routing_attempts = 0 where id = c.id;
  end if;
  perform set_config('app.assignment_reason', '', true);
  update public.contacts set ai_authorized_at = coalesce(ai_authorized_at, now()) where id = c.contact_id;

  -- Cliente esperando resposta: a IA responde agora.
  select direction into last_dir from public.messages where conversation_id = c.id order by sent_at desc, id desc limit 1;
  if last_dir = 'in' then
    perform app.enqueue_agent_turn(c.organization_id, c.id, 0);
  end if;
end $$;

revoke execute on function public.return_conversation_to_ai(uuid, uuid, text) from public, anon;
grant execute on function public.return_conversation_to_ai(uuid, uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. LGPD: motivo das decisões entra no apagamento (padrão do 10a)
-- -----------------------------------------------------------------------------

alter function app.erase_contact(uuid, uuid) rename to erase_contact_passagens;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  update public.ai_router_decisions d set reason = '[apagado – LGPD]'
   where d.organization_id = p_org
     and d.conversation_id in (select cv.id from public.conversations cv
                                where cv.organization_id = p_org and cv.contact_id = p_contact);
  get diagnostics n = row_count;
  receipt := app.erase_contact_passagens(p_org, p_contact);
  return receipt || jsonb_build_object('decisoes_da_triagem', n);
end $$;

revoke execute on function app.erase_contact_passagens(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
