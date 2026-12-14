-- =============================================================================
-- Fase 13 · Memória do contato, sentimento da conversa e radar (ADR 0044)
--   * contact_memories: fatos curtos sobre o contato ("prefere de manhã", "tem medo de agulha").
--     O agente grava pela ferramenta `lembrar` (worker); a equipe vê, acrescenta e apaga na tela.
--     A visibilidade segue a do contato (carteira, ADR 0009).
--   * conversations.sentiment*: leitura do humor da conversa, gravada só pelo worker
--     (job conversation.analyze), quando a empresa liga `organizations.sentiment_enabled`.
--   * O radar (/atendimento/radar) é só leitura: usa awaiting_since, last_handoff_at e o sentimento.
-- Compatível com o código anterior: tabela, colunas e um trigger que só enfileira job novo
-- (o worker antigo deixa o job sem handler, que falha e morre sem efeito).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Memória do contato
-- -----------------------------------------------------------------------------
create table public.contact_memories (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  contact_id uuid not null,
  fact text not null check (char_length(trim(fact)) between 3 and 300),
  source text not null default 'user' check (source in ('user', 'ai_agent')),
  agent_id uuid references public.ai_agents (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade
);
create index contact_memories_contact on public.contact_memories (organization_id, contact_id, created_at desc);

create trigger touch_updated_at before update on public.contact_memories
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.contact_memories
  for each row execute function app.audit_row();

alter table public.contact_memories enable row level security;
grant all on public.contact_memories to service_role;
grant select, delete on public.contact_memories to authenticated;
grant insert (organization_id, contact_id, fact) on public.contact_memories to authenticated;
grant update (fact) on public.contact_memories to authenticated;

-- Quem vê o contato vê a memória; atendente acrescenta e corrige; apaga quem escreveu ou gerente.
create policy contact_memories_select on public.contact_memories for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and exists (select 1 from public.contacts c where c.id = contact_memories.contact_id));
create policy contact_memories_insert on public.contact_memories for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[])
              and app.has_role(organization_id, 'agent')
              and exists (select 1 from public.contacts c where c.id = contact_memories.contact_id));
create policy contact_memories_update on public.contact_memories for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
         and exists (select 1 from public.contacts c where c.id = contact_memories.contact_id))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent'));
create policy contact_memories_delete on public.contact_memories for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and ((created_by = auth.uid() and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'))
         and exists (select 1 from public.contacts c where c.id = contact_memories.contact_id));

-- Ferramenta nova do agente (a lista fixa da versão ganha `lembrar`).
alter table public.ai_agent_versions drop constraint if exists ai_agent_versions_tools_check;
alter table public.ai_agent_versions add constraint ai_agent_versions_tools_check
  check (tools <@ array['atualizar_contato', 'salvar_lead', 'criar_tarefa', 'lembrar', 'transferir_para_humano']);

-- -----------------------------------------------------------------------------
-- 2. Sentimento da conversa (só o worker grava)
-- -----------------------------------------------------------------------------
alter table public.organizations
  add column sentiment_enabled boolean not null default false;
grant update (sentiment_enabled) on public.organizations to authenticated;

alter table public.conversations
  add column sentiment text check (sentiment in ('positivo', 'neutro', 'negativo', 'irritado')),
  add column sentiment_reason text check (sentiment_reason is null or char_length(sentiment_reason) <= 200),
  add column sentiment_at timestamptz;
-- conversations já tem grant de SELECT na tabela inteira; nenhum grant de UPDATE nestas colunas.

-- Mensagem do cliente numa empresa com sentimento ligado: analisa 10 min depois da última
-- (o job pendente é um por conversa; mensagens novas empurram o horário).
create or replace function app.enqueue_sentiment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  key text := 'conversation.analyze:' || new.conversation_id;
begin
  if new.direction <> 'in' then return null; end if;
  if not exists (select 1 from public.organizations o where o.id = new.organization_id and o.sentiment_enabled) then
    return null;
  end if;
  update public.jobs set run_at = now() + interval '10 minutes'
   where dedupe_key = key and status = 'pending';
  if not found then
    perform app.enqueue_job(new.organization_id, 'conversation.analyze',
                            jsonb_build_object('conversation_id', new.conversation_id), key,
                            now() + interval '10 minutes');
  end if;
  return null;
end $$;
revoke execute on function app.enqueue_sentiment() from public;

create trigger message_sentiment after insert on public.messages
  for each row execute function app.enqueue_sentiment();

create index conversations_radar on public.conversations (organization_id, sentiment_at desc)
  where sentiment in ('negativo', 'irritado');

-- -----------------------------------------------------------------------------
-- 3. LGPD: memória e motivo do sentimento entram no apagamento (padrão do 10a)
-- -----------------------------------------------------------------------------
alter function app.erase_contact(uuid, uuid) rename to erase_contact_triagem;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n_mem int;
  n_sent int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  delete from public.contact_memories m where m.organization_id = p_org and m.contact_id = p_contact;
  get diagnostics n_mem = row_count;
  update public.conversations cv set sentiment_reason = null
   where cv.organization_id = p_org and cv.contact_id = p_contact and cv.sentiment_reason is not null;
  get diagnostics n_sent = row_count;
  receipt := app.erase_contact_triagem(p_org, p_contact);
  return receipt || jsonb_build_object('memorias', n_mem, 'sentimentos', n_sent);
end $$;

revoke execute on function app.erase_contact_triagem(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
