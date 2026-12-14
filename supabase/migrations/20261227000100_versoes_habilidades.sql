-- =============================================================================
-- Fase 16 · Voltar versão do agente e habilidades reutilizáveis (ADR 0047)
--   * ai_agent_publications: histórico append-only de cada publicação (quem, quando, de qual versão
--     para qual, motivo). Nasce por trigger quando `ai_agents.published_version_id` muda; o motivo
--     vem do GUC `app.publish_reason`. Voltar = publicar uma versão mais antiga (tipo 'voltar').
--   * ai_skills: blocos de instruções da empresa ("Como falar de preço", "Objeções") que vários
--     agentes usam. A versão guarda quais (`skill_ids`, imutável depois de publicada, como as
--     fontes); o texto da habilidade é vivo (editar muda todos os agentes que usam, como as fontes
--     da base). Habilidade em uso não se apaga: desativa.
-- Compatível com o código anterior: colunas com default e tabelas novas.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Habilidades
-- -----------------------------------------------------------------------------
create table public.ai_skills (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  instructions text not null check (char_length(btrim(instructions)) between 1 and 6000),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index ai_skills_name on public.ai_skills (organization_id, lower(btrim(name)));

create trigger touch_updated_at before update on public.ai_skills
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.ai_skills
  for each row execute function app.audit_row();

alter table public.ai_skills enable row level security;
grant all on public.ai_skills to service_role;
grant select, delete on public.ai_skills to authenticated;
grant insert (organization_id, name, description, instructions, active) on public.ai_skills to authenticated;
grant update (name, description, instructions, active) on public.ai_skills to authenticated;
-- Como as versões (prompt): só gerente+ lê e escreve.
create policy ai_skills_select on public.ai_skills for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy ai_skills_insert on public.ai_skills for insert to authenticated
  with check (app.has_role(organization_id, 'manager'));
create policy ai_skills_update on public.ai_skills for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy ai_skills_delete on public.ai_skills for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

-- Habilidade usada por alguma versão (publicada ou rascunho) não se apaga.
create or replace function app.ai_skill_delete_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() < 2 and exists (
    select 1 from public.ai_agent_versions v
     where v.organization_id = old.organization_id and old.id = any (v.skill_ids)) then
    raise exception 'Esta habilidade está em uso por algum agente. Desative em vez de apagar.'
      using errcode = 'P0001', hint = 'skill_in_use';
  end if;
  return old;
end $$;
revoke execute on function app.ai_skill_delete_guard() from public;

-- -----------------------------------------------------------------------------
-- 2. Versão do agente: quais habilidades usa
-- -----------------------------------------------------------------------------
alter table public.ai_agent_versions add column skill_ids uuid[] not null default '{}'
  check (cardinality(skill_ids) <= 10);
grant insert (skill_ids), update (skill_ids) on public.ai_agent_versions to authenticated;

create trigger ai_skill_delete_guard before delete on public.ai_skills
  for each row execute function app.ai_skill_delete_guard();

create or replace function app.ai_version_skills_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if cardinality(new.skill_ids) = 0 then
    return new;
  end if;
  if (select count(distinct x) from unnest(new.skill_ids) x) <> cardinality(new.skill_ids)
     or (select count(*) from public.ai_skills s
          where s.organization_id = new.organization_id and s.id = any (new.skill_ids))
        <> cardinality(new.skill_ids) then
    raise exception 'Alguma habilidade escolhida não existe nesta empresa.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;
revoke execute on function app.ai_version_skills_check() from public;
create trigger ai_version_skills_check before insert or update of skill_ids on public.ai_agent_versions
  for each row execute function app.ai_version_skills_check();

-- Versão publicada não muda (agora também as habilidades).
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
          new.booking_event_type_id, new.transfer_agent_ids, new.skill_ids)
       is distinct from (old.system_prompt, old.model, old.effort, old.tools, old.guardrails, old.agent_id, old.knowledge_source_ids,
                         old.booking_event_type_id, old.transfer_agent_ids, old.skill_ids) then
    raise exception 'Versão já publicada não pode ser alterada: crie uma nova.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Histórico de publicações
-- -----------------------------------------------------------------------------
create table public.ai_agent_publications (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  agent_id uuid not null,
  version_id uuid not null references public.ai_agent_versions (id) on delete cascade,
  previous_version_id uuid references public.ai_agent_versions (id) on delete set null,
  kind text not null check (kind in ('publicar', 'voltar')),
  reason text not null default '' check (char_length(reason) <= 300),
  actor_kind public.actor_kind not null default 'user',
  actor_id uuid,
  created_at timestamptz not null default now(),
  foreign key (organization_id, agent_id) references public.ai_agents (organization_id, id) on delete cascade
);
create index ai_agent_publications_agent on public.ai_agent_publications (organization_id, agent_id, created_at desc);

alter table public.ai_agent_publications enable row level security;
grant all on public.ai_agent_publications to service_role;
grant select on public.ai_agent_publications to authenticated;
create policy ai_publications_select on public.ai_agent_publications for select to authenticated
  using (app.has_role(organization_id, 'manager'));

create or replace function app.ai_publication_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Apagar o agente ou a empresa (cascata) leva o histórico junto.
  if tg_op = 'DELETE' and pg_trigger_depth() >= 2 then
    return old;
  end if;
  if tg_op = 'UPDATE' and pg_trigger_depth() >= 2 and new.id = old.id and new.version_id = old.version_id then
    return new; -- FK set null da versão anterior
  end if;
  raise exception 'O histórico de publicações não muda.' using errcode = 'P0001', hint = 'append_only';
end $$;
create trigger ai_publication_immutable before update or delete on public.ai_agent_publications
  for each row execute function app.ai_publication_immutable();

create or replace function app.ai_agent_log_publication() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_new int;
  v_old int;
begin
  if new.published_version_id is null
     or (tg_op = 'UPDATE' and new.published_version_id is not distinct from old.published_version_id) then
    return null;
  end if;
  select version into v_new from public.ai_agent_versions where id = new.published_version_id;
  if tg_op = 'UPDATE' and old.published_version_id is not null then
    select version into v_old from public.ai_agent_versions where id = old.published_version_id;
  end if;
  insert into public.ai_agent_publications
    (organization_id, agent_id, version_id, previous_version_id, kind, reason, actor_kind, actor_id)
  values
    (new.organization_id, new.id, new.published_version_id,
     case when tg_op = 'UPDATE' then old.published_version_id end,
     case when v_old is not null and v_new < v_old then 'voltar' else 'publicar' end,
     left(coalesce(nullif(btrim(current_setting('app.publish_reason', true)), ''), ''), 300),
     app.actor_kind_now(), auth.uid());
  return null;
end $$;
revoke execute on function app.ai_agent_log_publication() from public;
create trigger ai_agent_log_publication after insert or update of published_version_id on public.ai_agents
  for each row execute function app.ai_agent_log_publication();

-- Agentes que já estão no ar: uma linha de partida no histórico (sem autor).
insert into public.ai_agent_publications (organization_id, agent_id, version_id, kind, reason, actor_kind, created_at)
select a.organization_id, a.id, a.published_version_id, 'publicar', '', 'system', coalesce(v.published_at, now())
  from public.ai_agents a
  join public.ai_agent_versions v on v.id = a.published_version_id;
