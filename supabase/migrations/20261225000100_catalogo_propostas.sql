-- =============================================================================
-- Fase 14 · Catálogo e propostas em PDF (ADR 0045)
--   * catalog_items: produtos e serviços com preço (centavos + moeda). Todos leem; gerente edita.
--   * proposals + proposal_items: proposta numerada por empresa (#1, #2…), para um contato (e,
--     opcionalmente, um lead). Itens com quantidade inteira e preço em centavos; subtotal e total
--     calculados pelo banco. Só o rascunho muda de conteúdo; o status segue uma máquina fixa:
--     rascunho → enviada → aceita | recusada | expirada; enviada → rascunho (voltar a editar).
--   * O cliente vê e decide por um link assinado (HMAC, sem coluna); a decisão grava a linha do
--     tempo do lead e avisa quem criou (aviso novo `proposta`).
-- Compatível com o código anterior: só tabelas novas e checks ampliados.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Catálogo
-- -----------------------------------------------------------------------------
create table public.catalog_items (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  kind text not null default 'servico' check (kind in ('produto', 'servico')),
  unit text not null default 'un' check (char_length(trim(unit)) between 1 and 20),
  sku text check (sku is null or char_length(sku) between 1 and 40),
  price_cents bigint not null default 0 check (price_cents between 0 and 100000000000),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index catalog_items_sku on public.catalog_items (organization_id, lower(sku)) where sku is not null;
create index catalog_items_name on public.catalog_items (organization_id, active, name);

create trigger touch_updated_at before update on public.catalog_items
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.catalog_items
  for each row execute function app.audit_row();

alter table public.catalog_items enable row level security;
grant all on public.catalog_items to service_role;
grant select, delete on public.catalog_items to authenticated;
grant insert (organization_id, name, description, kind, unit, sku, price_cents, currency, active) on public.catalog_items to authenticated;
grant update (name, description, kind, unit, sku, price_cents, currency, active) on public.catalog_items to authenticated;
create policy catalog_items_select on public.catalog_items for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy catalog_items_insert on public.catalog_items for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy catalog_items_update on public.catalog_items for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy catalog_items_delete on public.catalog_items for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));

-- -----------------------------------------------------------------------------
-- 2. Propostas
-- -----------------------------------------------------------------------------
create table public.proposals (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  number int not null default 0,
  contact_id uuid not null,
  lead_id uuid,
  title text not null check (char_length(trim(title)) between 1 and 160),
  status text not null default 'rascunho' check (status in ('rascunho', 'enviada', 'aceita', 'recusada', 'expirada')),
  valid_until date,
  notes text not null default '' check (char_length(notes) <= 2000),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  subtotal_cents bigint not null default 0 check (subtotal_cents >= 0),
  total_cents bigint not null default 0 check (total_cents >= 0),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  sent_at timestamptz,
  viewed_at timestamptz,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, number),
  foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete cascade,
  foreign key (organization_id, lead_id) references public.leads (organization_id, id) on delete set null (lead_id)
);
create index proposals_list on public.proposals (organization_id, status, created_at desc);
create index proposals_contact on public.proposals (organization_id, contact_id, created_at desc);

create table public.proposal_items (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  proposal_id uuid not null,
  catalog_item_id uuid,
  description text not null check (char_length(trim(description)) between 1 and 300),
  quantity int not null default 1 check (quantity between 1 and 100000),
  unit_price_cents bigint not null default 0 check (unit_price_cents between 0 and 100000000000),
  total_cents bigint generated always as (quantity::bigint * unit_price_cents) stored,
  position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (organization_id, proposal_id) references public.proposals (organization_id, id) on delete cascade,
  foreign key (organization_id, catalog_item_id) references public.catalog_items (organization_id, id) on delete set null (catalog_item_id)
);
create index proposal_items_proposal on public.proposal_items (proposal_id, position, id);

-- Número por empresa (#1, #2…): trava a empresa para não repetir em inserções simultâneas.
create or replace function app.proposal_number() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('proposta:' || new.organization_id));
  select coalesce(max(p.number), 0) + 1 into new.number from public.proposals p where p.organization_id = new.organization_id;
  return new;
end $$;
revoke execute on function app.proposal_number() from public;
create trigger proposal_number before insert on public.proposals
  for each row execute function app.proposal_number();

-- Máquina de status e conteúdo congelado fora do rascunho.
create or replace function app.proposal_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Apagamento LGPD troca o texto de qualquer proposta (fora da máquina de status).
  if current_setting('app.lgpd_erasure', true) = 'on' then
    return new;
  end if;
  if new.number <> old.number or new.contact_id <> old.contact_id or new.created_by is distinct from old.created_by then
    raise exception 'Número, contato e autor da proposta não mudam.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if old.status <> 'rascunho' and new.status = old.status and (
       new.title <> old.title or new.notes <> old.notes or new.discount_cents <> old.discount_cents
       or new.valid_until is distinct from old.valid_until or new.lead_id is distinct from old.lead_id
       or new.currency <> old.currency
       or ((new.subtotal_cents <> old.subtotal_cents or new.total_cents <> old.total_cents)
           and current_setting('app.proposal_recalc', true) is distinct from 'on')) then
    raise exception 'Só o rascunho da proposta pode ser editado. Volte para rascunho antes.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if new.status <> old.status then
    if not ((old.status = 'rascunho' and new.status = 'enviada')
         or (old.status = 'enviada' and new.status in ('aceita', 'recusada', 'expirada', 'rascunho'))) then
      raise exception 'A proposta não pode passar de % para %.', old.status, new.status using errcode = 'P0001', hint = 'proposal_status';
    end if;
    if new.status = 'enviada' then
      if not exists (select 1 from public.proposal_items i where i.proposal_id = new.id) then
        raise exception 'Adicione ao menos um item antes de enviar.' using errcode = 'P0001', hint = 'proposal_empty';
      end if;
      new.sent_at := coalesce(new.sent_at, now());
    end if;
    if new.status in ('aceita', 'recusada', 'expirada') then new.decided_at := now(); end if;
    if new.status = 'rascunho' then
      new.sent_at := null;
      new.viewed_at := null;
    end if;
  end if;
  -- Total sempre coerente com o desconto.
  new.total_cents := greatest(new.subtotal_cents - new.discount_cents, 0);
  return new;
end $$;
revoke execute on function app.proposal_guard() from public;
create trigger proposal_guard before update on public.proposals
  for each row execute function app.proposal_guard();

create or replace function app.proposal_insert_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.status := 'rascunho';
  new.subtotal_cents := 0;
  new.total_cents := 0;
  new.sent_at := null; new.viewed_at := null; new.decided_at := null;
  return new;
end $$;
revoke execute on function app.proposal_insert_defaults() from public;
create trigger proposal_insert_defaults before insert on public.proposals
  for each row execute function app.proposal_insert_defaults();

-- Itens só mudam no rascunho; o subtotal é a soma dos itens.
create or replace function app.proposal_items_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pid uuid := coalesce(new.proposal_id, old.proposal_id);
  st text;
begin
  select p.status into st from public.proposals p where p.id = pid;
  if st is not null and st <> 'rascunho' then
    raise exception 'Só o rascunho da proposta pode ser editado. Volte para rascunho antes.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  if tg_op = 'UPDATE' and new.proposal_id <> old.proposal_id then
    raise exception 'O item não muda de proposta.' using errcode = 'P0001', hint = 'proposal_locked';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function app.proposal_items_guard() from public;
create trigger proposal_items_guard before insert or update or delete on public.proposal_items
  for each row execute function app.proposal_items_guard();

create or replace function app.proposal_items_total() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pid uuid := coalesce(new.proposal_id, old.proposal_id);
begin
  perform set_config('app.proposal_recalc', 'on', true);
  update public.proposals p
     set subtotal_cents = coalesce((select sum(i.total_cents) from public.proposal_items i where i.proposal_id = pid), 0)
   where p.id = pid;
  perform set_config('app.proposal_recalc', 'off', true);
  return null;
end $$;
revoke execute on function app.proposal_items_total() from public;
create trigger proposal_items_total after insert or update or delete on public.proposal_items
  for each row execute function app.proposal_items_total();

do $$
declare t text;
begin
  foreach t in array array['proposals', 'proposal_items'] loop
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;
create trigger touch_updated_at before update on public.proposals
  for each row execute function app.touch_updated_at();

alter table public.proposals enable row level security;
alter table public.proposal_items enable row level security;
grant all on public.proposals, public.proposal_items to service_role;
grant select, delete on public.proposals to authenticated;
grant insert (organization_id, contact_id, lead_id, title, valid_until, notes, discount_cents, currency) on public.proposals to authenticated;
grant update (lead_id, title, valid_until, notes, discount_cents, status, decision_note) on public.proposals to authenticated;
grant select, delete on public.proposal_items to authenticated;
grant insert (organization_id, proposal_id, catalog_item_id, description, quantity, unit_price_cents, position) on public.proposal_items to authenticated;
grant update (description, quantity, unit_price_cents, position) on public.proposal_items to authenticated;

-- Vê a proposta quem vê o contato (carteira); atendente cria e edita; apaga o rascunho quem criou ou gerente.
create policy proposals_select on public.proposals for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and exists (select 1 from public.contacts c where c.id = proposals.contact_id));
create policy proposals_insert on public.proposals for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
              and exists (select 1 from public.contacts c where c.id = proposals.contact_id)
              and (lead_id is null or exists (select 1 from public.leads l where l.id = proposals.lead_id)));
create policy proposals_update on public.proposals for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
         and exists (select 1 from public.contacts c where c.id = proposals.contact_id))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
              and (lead_id is null or exists (select 1 from public.leads l where l.id = proposals.lead_id)));
create policy proposals_delete on public.proposals for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and status = 'rascunho'
         and ((created_by = auth.uid() and app.has_role(organization_id, 'agent')) or app.has_role(organization_id, 'manager'))
         and exists (select 1 from public.contacts c where c.id = proposals.contact_id));

create policy proposal_items_select on public.proposal_items for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and exists (select 1 from public.proposals p where p.id = proposal_items.proposal_id));
create policy proposal_items_write on public.proposal_items for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
              and exists (select 1 from public.proposals p where p.id = proposal_items.proposal_id));
create policy proposal_items_update on public.proposal_items for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
         and exists (select 1 from public.proposals p where p.id = proposal_items.proposal_id));
create policy proposal_items_delete on public.proposal_items for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'agent')
         and exists (select 1 from public.proposals p where p.id = proposal_items.proposal_id));

-- Ferramenta nova do agente: consultar o catálogo.
alter table public.ai_agent_versions drop constraint if exists ai_agent_versions_tools_check;
alter table public.ai_agent_versions add constraint ai_agent_versions_tools_check
  check (tools <@ array['atualizar_contato', 'salvar_lead', 'criar_tarefa', 'lembrar', 'ver_catalogo', 'transferir_para_humano']);

-- -----------------------------------------------------------------------------
-- 3. Linha do tempo do lead e aviso para quem criou
-- -----------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('conversa', 'ia_passou', 'followup', 'tarefa', 'reuniao', 'alerta_ia', 'automacao_pausada', 'automacao', 'proposta'));
alter table public.notifications drop constraint notifications_link_kind_check;
alter table public.notifications add constraint notifications_link_kind_check
  check (link_kind in ('conversation', 'lead', 'task', 'booking', 'contact', 'ai_usage', 'automation', 'followup', 'proposal'));
alter table public.notification_preferences drop constraint notification_preferences_muted_kinds_check;
alter table public.notification_preferences add constraint notification_preferences_muted_kinds_check
  check (muted_kinds <@ array['conversa', 'ia_passou', 'followup', 'tarefa', 'reuniao', 'alerta_ia', 'automacao_pausada', 'proposta']::text[]);

create or replace function app.proposal_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  who text;
  label text := '#' || new.number;
begin
  if new.status = old.status then return null; end if;
  k := case new.status when 'enviada' then 'proposal_sent' when 'aceita' then 'proposal_accepted'
                       when 'recusada' then 'proposal_declined' when 'expirada' then 'proposal_expired' else null end;
  if k is null then return null; end if;
  if new.lead_id is not null then
    insert into public.lead_activities (organization_id, lead_id, kind, actor_kind, actor_id, payload)
    values (new.organization_id, new.lead_id, k, app.actor_kind_now(), app.actor_id_now(),
            jsonb_build_object('proposal_id', new.id, 'number', new.number, 'total_cents', new.total_cents, 'currency', new.currency));
  end if;
  if new.status in ('aceita', 'recusada') and new.created_by is not null then
    select app.first_name(c.name) into who from public.contacts c where c.id = new.contact_id;
    perform app.notify(new.organization_id, new.created_by, 'proposta',
                       'Proposta ' || label || case new.status when 'aceita' then ' aceita' else ' recusada' end,
                       coalesce(who, 'O cliente') || case new.status when 'aceita' then ' aceitou a proposta.' else ' recusou a proposta.' end,
                       'proposal', new.id, new.contact_id, 'proposta:' || new.id || ':' || new.status);
  end if;
  return null;
end $$;
revoke execute on function app.proposal_events() from public;
create trigger proposal_events after update of status on public.proposals
  for each row execute function app.proposal_events();

-- -----------------------------------------------------------------------------
-- 4. LGPD: texto livre da proposta entra no apagamento (padrão do 10a)
-- -----------------------------------------------------------------------------
alter function app.erase_contact(uuid, uuid) rename to erase_contact_memoria;

create or replace function app.erase_contact(p_org uuid, p_contact uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n int;
  receipt jsonb;
begin
  perform set_config('app.lgpd_erasure', 'on', true);
  -- O proposal_guard deixa passar em modo apagamento: troca o texto mesmo de proposta enviada.
  update public.proposals p
     set title = 'Proposta #' || p.number, notes = '', decision_note = null
   where p.organization_id = p_org and p.contact_id = p_contact;
  get diagnostics n = row_count;
  receipt := app.erase_contact_memoria(p_org, p_contact);
  return receipt || jsonb_build_object('propostas', n);
end $$;

revoke execute on function app.erase_contact_memoria(uuid, uuid) from public;
revoke execute on function app.erase_contact(uuid, uuid) from public;
grant execute on function app.erase_contact(uuid, uuid) to service_role;
