-- =============================================================================
-- Fase 4b — Base de conhecimento e mídia (ADR 0017)
-- Fontes (texto, arquivo, página, FAQ) viram trechos com embedding (pgvector) e texto
-- completo em português; a busca junta os dois por reciprocal rank fusion. Áudio, imagem
-- e PDF do cliente viram `messages.derived_text`. Trigger só enfileira; nunca faz HTTP.
-- =============================================================================

create extension if not exists vector with schema extensions;

create type public.knowledge_source_kind as enum ('texto', 'arquivo', 'url', 'faq');
create type public.knowledge_source_status as enum ('pendente', 'indexando', 'pronta', 'falhou');

-- unaccent não é imutável (depende do dicionário); este invólucro fixa o dicionário para
-- poder entrar em coluna gerada e índice. Busca "avaliacao" acha "avaliação".
create or replace function app.f_unaccent(t text) returns text
language sql immutable parallel safe strict set search_path = '' as $$
  select extensions.unaccent('extensions.unaccent'::regdictionary, t)
$$;

-- -----------------------------------------------------------------------------
-- Fontes, FAQ e trechos
-- -----------------------------------------------------------------------------

create table public.ai_knowledge_sources (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind public.knowledge_source_kind not null,
  title text not null check (char_length(title) between 1 and 160),
  -- Texto colado (kind = texto). Arquivo e página têm o texto extraído só nos trechos.
  body text check (char_length(body) <= 200000),
  url text check (url is null or (char_length(url) <= 2000 and url ~ '^https?://')),
  storage_path text,
  file_name text check (char_length(file_name) <= 255),
  file_mime text check (char_length(file_mime) <= 120),
  file_size bigint check (file_size >= 0),
  status public.knowledge_source_status not null default 'pendente',
  error text check (char_length(error) <= 500),
  -- Sobe a cada mudança de conteúdo: o job só grava o resultado da revisão que leu.
  revision int not null default 1,
  content_hash text,
  chunk_count int not null default 0 check (chunk_count >= 0),
  -- Modelo de embedding dos trechos (null = só busca por texto, sem chave de embedding).
  embedding_model text,
  indexed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (
    (kind = 'texto' and body is not null)
    or (kind = 'url' and url is not null)
    or (kind = 'arquivo' and storage_path is not null)
    or kind = 'faq'
  )
);
create index on public.ai_knowledge_sources (organization_id, created_at desc);

create table public.ai_faq_items (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  source_id uuid not null,
  question text not null check (char_length(question) between 1 and 500),
  answer text not null check (char_length(answer) between 1 and 4000),
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, source_id) references public.ai_knowledge_sources (organization_id, id) on delete cascade
);
create index on public.ai_faq_items (source_id, position);

create table public.ai_chunks (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  source_id uuid not null,
  ord int not null check (ord >= 0),
  content text not null check (char_length(content) between 1 and 12000),
  tokens int not null default 0 check (tokens >= 0),
  embedding extensions.vector(1536),
  tsv tsvector generated always as (to_tsvector('portuguese'::regconfig, app.f_unaccent(content))) stored,
  created_at timestamptz not null default now(),
  foreign key (organization_id, source_id) references public.ai_knowledge_sources (organization_id, id) on delete cascade
);
create index on public.ai_chunks (organization_id, source_id, ord);
create index ai_chunks_embedding_idx on public.ai_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index ai_chunks_tsv_idx on public.ai_chunks using gin (tsv);

-- Cada busca (do agente ou do "testar busca") fica registrada: aparece no trace.
create table public.knowledge_searches (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  run_id uuid,
  query text not null check (char_length(query) <= 2000),
  -- [{ chunk_id, source_id, score }]
  results jsonb not null default '[]',
  created_at timestamptz not null default now(),
  foreign key (organization_id, run_id) references public.ai_agent_runs (organization_id, id) on delete cascade
);
create index on public.knowledge_searches (run_id);
create index on public.knowledge_searches (organization_id, created_at desc);

-- Fontes da versão do agente: ficam na própria versão, então a versão publicada continua imutável.
alter table public.ai_agent_versions add column knowledge_source_ids uuid[] not null default '{}'
  check (cardinality(knowledge_source_ids) <= 50);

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
     and (new.system_prompt, new.model, new.effort, new.tools, new.guardrails, new.agent_id, new.knowledge_source_ids)
       is distinct from (old.system_prompt, old.model, old.effort, old.tools, old.guardrails, old.agent_id, old.knowledge_source_ids) then
    raise exception 'Versão já publicada não pode ser alterada: crie uma nova.' using errcode = 'P0001', hint = 'validation';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Custo: transcrição é cobrada por minuto de áudio.
-- -----------------------------------------------------------------------------

alter table public.ai_pricing add column per_minute_micros bigint not null default 0 check (per_minute_micros >= 0);
alter table public.llm_calls add column audio_seconds int not null default 0 check (audio_seconds >= 0);

-- Preços conferidos em 2026-12-03 (developers.openai.com/api/docs/pricing).
insert into public.ai_pricing (provider, model, input_per_mtok_micros, output_per_mtok_micros, cache_read_per_mtok_micros,
                               cache_write_per_mtok_micros, per_minute_micros, effective_from) values
  ('openai', 'text-embedding-3-small', 20000, 0, 0, 0, 0, '2026-01-01'),
  ('openai', 'gpt-transcribe', 0, 0, 0, 0, 4500, '2026-01-01'),
  ('fake', 'fake-embedding', 0, 0, 0, 0, 0, '2026-01-01'),
  ('fake', 'fake-transcribe', 0, 0, 0, 0, 0, '2026-01-01')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Indexar: conteúdo novo ou alterado → status pendente → job knowledge.index.
-- -----------------------------------------------------------------------------

create or replace function app.knowledge_source_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (new.body, new.url, new.storage_path) is distinct from (old.body, old.url, old.storage_path) then
    new.revision := old.revision + 1;
    new.status := 'pendente';
    new.error := null;
  end if;
  return new;
end $$;

create trigger knowledge_source_before_write before update on public.ai_knowledge_sources
  for each row execute function app.knowledge_source_before_write();

create or replace function app.knowledge_source_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pendente' and (tg_op = 'INSERT' or old.status is distinct from 'pendente' or new.revision <> old.revision) then
    perform app.enqueue_job(new.organization_id, 'knowledge.index', jsonb_build_object('source_id', new.id),
                            'knowledge.index:' || new.id);
  end if;
  return null;
end $$;

-- Sem "update of": a revisão muda no trigger before, fora da lista do SET.
create trigger knowledge_source_after_write after insert or update on public.ai_knowledge_sources
  for each row execute function app.knowledge_source_after_write();

-- Pergunta/resposta mudou: a fonte FAQ volta a indexar.
create or replace function app.faq_item_after_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sid uuid := coalesce(new.source_id, old.source_id);
begin
  update public.ai_knowledge_sources set revision = revision + 1, status = 'pendente', error = null where id = sid;
  return null;
end $$;

create trigger faq_item_after_write after insert or update or delete on public.ai_faq_items
  for each row execute function app.faq_item_after_write();

-- -----------------------------------------------------------------------------
-- Mídia do cliente → texto (job media.derive). O worker decide se há chave para isso.
-- -----------------------------------------------------------------------------

create or replace function app.message_media_ready() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.enqueue_job(new.organization_id, 'media.derive', jsonb_build_object('message_id', new.id),
                          'media.derive:' || new.id);
  return null;
end $$;

create trigger message_media_ready after update of media_status on public.messages
  for each row
  when (new.media_status = 'ready' and old.media_status is distinct from 'ready' and new.direction = 'in'
        and new.type in ('audio', 'image', 'document') and new.derived_text is null)
  execute function app.message_media_ready();

-- -----------------------------------------------------------------------------
-- Busca híbrida: vetor (cosseno) + texto completo em português, fundidos por RRF.
-- Sem embedding (org sem chave de embedding), vale só o texto. Security invoker: para
-- authenticated a RLS vale; o worker (service role) filtra pela organização recebida.
-- -----------------------------------------------------------------------------

create or replace function public.search_knowledge(p_org uuid, p_sources uuid[], p_query text,
                                                   p_embedding extensions.vector default null, p_limit int default 5)
returns table (chunk_id uuid, source_id uuid, source_title text, content text, score double precision)
language plpgsql stable set search_path = '' as $$
declare
  q text := nullif(trim(p_query), '');
  tsq tsquery;
  lim int := least(greatest(coalesce(p_limit, 5), 1), 20);
begin
  if q is null or cardinality(p_sources) = 0 then
    return;
  end if;
  -- Termos em OU (pergunta natural raramente tem todas as palavras do trecho).
  begin
    tsq := nullif(replace(plainto_tsquery('portuguese'::regconfig, app.f_unaccent(q))::text, ' & ', ' | '), '')::tsquery;
  exception when others then
    tsq := null;
  end;

  return query
  with vec as (
    select c.id, row_number() over (order by c.embedding operator(extensions.<=>) p_embedding) as r
      from public.ai_chunks c
     where p_embedding is not null and c.embedding is not null
       and c.organization_id = p_org and c.source_id = any (p_sources)
     order by c.embedding operator(extensions.<=>) p_embedding
     limit 20
  ),
  txt as (
    select c.id, row_number() over (order by ts_rank_cd(c.tsv, tsq) desc) as r
      from public.ai_chunks c
     where tsq is not null and c.tsv @@ tsq
       and c.organization_id = p_org and c.source_id = any (p_sources)
     order by ts_rank_cd(c.tsv, tsq) desc
     limit 20
  ),
  fused as (
    select u.id, sum(1.0 / (60 + u.r)) as s
      from (select * from vec union all select * from txt) u
     group by u.id
  )
  select c.id, c.source_id, s.title, c.content, f.s::double precision
    from fused f
    join public.ai_chunks c on c.id = f.id
    join public.ai_knowledge_sources s on s.id = c.source_id and s.organization_id = c.organization_id
   order by f.s desc, c.ord
   limit lim;
end $$;

-- -----------------------------------------------------------------------------
-- updated_at, auditoria, sinais
-- -----------------------------------------------------------------------------

create trigger touch_updated_at before update on public.ai_knowledge_sources
  for each row execute function app.touch_updated_at();
create trigger touch_updated_at before update on public.ai_faq_items
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.ai_knowledge_sources
  for each row execute function app.audit_row();
create trigger audit_row after insert or update or delete on public.ai_faq_items
  for each row execute function app.audit_row();
create trigger signal_knowledge after insert or update of status on public.ai_knowledge_sources
  for each row execute function app.signal_row('knowledge');

-- -----------------------------------------------------------------------------
-- RLS + grants: a base é configuração da IA, então é do gerente para cima.
-- Status, trechos e buscas só o worker/servidor grava.
-- -----------------------------------------------------------------------------

alter table public.ai_knowledge_sources enable row level security;
alter table public.ai_faq_items enable row level security;
alter table public.ai_chunks enable row level security;
alter table public.knowledge_searches enable row level security;

grant all on public.ai_knowledge_sources, public.ai_faq_items, public.ai_chunks, public.knowledge_searches to service_role;

grant select,
  insert (id, organization_id, kind, title, body, url, storage_path, file_name, file_mime, file_size, created_by),
  update (title, body, url),
  delete
  on public.ai_knowledge_sources to authenticated;
create policy knowledge_sources_select on public.ai_knowledge_sources for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy knowledge_sources_insert on public.ai_knowledge_sources for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and created_by = auth.uid());
create policy knowledge_sources_update on public.ai_knowledge_sources for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));
create policy knowledge_sources_delete on public.ai_knowledge_sources for delete to authenticated
  using (app.has_role(organization_id, 'manager'));

grant select, insert (organization_id, source_id, question, answer, position), update (question, answer, position), delete
  on public.ai_faq_items to authenticated;
create policy faq_items_select on public.ai_faq_items for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy faq_items_write on public.ai_faq_items for all to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

grant select on public.ai_chunks, public.knowledge_searches to authenticated;
create policy chunks_select on public.ai_chunks for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy knowledge_searches_select on public.knowledge_searches for select to authenticated
  using (app.has_role(organization_id, 'manager'));

grant insert (knowledge_source_ids), update (knowledge_source_ids) on public.ai_agent_versions to authenticated;

grant execute on function public.search_knowledge(uuid, uuid[], text, extensions.vector, int) to authenticated, service_role;
grant usage on schema extensions to authenticated, service_role;
