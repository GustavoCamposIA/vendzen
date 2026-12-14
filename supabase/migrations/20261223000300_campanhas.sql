-- =============================================================================
-- Fase 12e · Origem por campanha e custo por agendamento (ADR 0043)
-- A agência cadastra as campanhas da clínica (nome, código, canal, investimento). O contato
-- ganha a campanha no primeiro toque, por trigger (nunca pela tela, nunca sobrescreve):
--   * captação com UTM: utm_campaign (ou utm_content) igual ao código ou ao utm da campanha;
--   * WhatsApp: "#codigo" na mensagem que abre um contato (nenhuma outra do cliente nas 12 h
--     anteriores; a conversa é uma só por número, então quem volta pelo anúncio também conta).
-- Nada de dado de contato na campanha: não entra na cascata da LGPD (contacts.campaign_id vira
-- null se a campanha for apagada; o apagamento anonimiza o contato, não a campanha).
-- Compatível com o código anterior: tabela e coluna novas; os triggers só preenchem a coluna.
-- =============================================================================

create table public.ad_campaigns (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  -- Código curto do anúncio ("botox-dez"): vai no texto pronto do WhatsApp como #botox-dez.
  code text not null check (code ~ '^[a-z0-9][a-z0-9-]{1,29}$'),
  channel text not null default 'meta' check (channel in ('meta', 'google', 'tiktok', 'instagram', 'indicacao', 'outro')),
  -- utm_campaign do link do anúncio, quando diferente do código (minúsculas).
  utm_campaign text check (utm_campaign is null or char_length(utm_campaign) between 1 and 100),
  spend_cents bigint not null default 0 check (spend_cents >= 0),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  starts_on date,
  ends_on date check (ends_on is null or starts_on is null or ends_on >= starts_on),
  status text not null default 'ativa' check (status in ('ativa', 'encerrada')),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code)
);
create unique index ad_campaigns_utm_unique on public.ad_campaigns (organization_id, utm_campaign) where utm_campaign is not null;

create trigger touch_updated_at before update on public.ad_campaigns
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.ad_campaigns
  for each row execute function app.audit_row();

alter table public.ad_campaigns enable row level security;
grant all on public.ad_campaigns to service_role;
grant select, delete on public.ad_campaigns to authenticated;
grant insert (organization_id, name, code, channel, utm_campaign, spend_cents, currency, starts_on, ends_on, status)
  on public.ad_campaigns to authenticated;
grant update (name, code, channel, utm_campaign, spend_cents, currency, starts_on, ends_on, status)
  on public.ad_campaigns to authenticated;
create policy ad_campaigns_select on public.ad_campaigns for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy ad_campaigns_insert on public.ad_campaigns for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy ad_campaigns_update on public.ad_campaigns for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy ad_campaigns_delete on public.ad_campaigns for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));

-- -----------------------------------------------------------------------------
-- Contato → campanha (primeiro toque). Sem grant de escrita para authenticated: só os triggers.
-- -----------------------------------------------------------------------------
alter table public.contacts
  add column campaign_id uuid,
  add constraint contacts_campaign_fk foreign key (organization_id, campaign_id)
    references public.ad_campaigns (organization_id, id) on delete set null (campaign_id);
create index on public.contacts (organization_id, campaign_id) where campaign_id is not null;
-- contacts tem grant de SELECT por coluna (o CPF cifrado fica de fora): a nova entra na lista.
grant select (campaign_id) on public.contacts to authenticated;

-- Campanha por UTM (source_meta.utm de captação/lead). Só campanha ativa da mesma empresa.
create or replace function app.campaign_from_meta(p_org uuid, p_meta jsonb)
returns uuid language sql stable security definer set search_path = '' as $$
  with keys as (
    select lower(trim(v)) k
      from (values (p_meta -> 'utm' ->> 'utm_campaign'), (p_meta -> 'utm' ->> 'utm_content')) t(v)
     where v is not null and trim(v) <> ''
  )
  select c.id from public.ad_campaigns c, keys
   where c.organization_id = p_org and c.status = 'ativa'
     and (c.code = keys.k or c.utm_campaign = keys.k)
   order by c.created_at desc
   limit 1;
$$;

-- Campanha por "#codigo" num texto (o primeiro código que existir na empresa).
create or replace function app.campaign_from_text(p_org uuid, p_text text)
returns uuid language sql stable security definer set search_path = '' as $$
  select c.id
    from regexp_matches(lower(coalesce(p_text, '')), '#([a-z0-9][a-z0-9-]{1,29})', 'g') with ordinality m(code, n)
    join public.ad_campaigns c on c.organization_id = p_org and c.code = m.code[1] and c.status = 'ativa'
   order by m.n
   limit 1;
$$;

revoke execute on function app.campaign_from_meta(uuid, jsonb) from public, anon, authenticated;
revoke execute on function app.campaign_from_text(uuid, text) from public, anon, authenticated;

create or replace function app.contact_campaign_on_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.campaign_id is null and new.source_meta ? 'utm' then
    new.campaign_id := app.campaign_from_meta(new.organization_id, new.source_meta);
  end if;
  return new;
end $$;
create trigger contact_campaign before insert on public.contacts
  for each row execute function app.contact_campaign_on_insert();

-- Lead de captação para um contato que já existia: marca a campanha se ele ainda não tem.
create or replace function app.lead_campaign_on_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  camp uuid;
begin
  if new.contact_id is null or not (new.source_meta ? 'utm') then
    return null;
  end if;
  camp := app.campaign_from_meta(new.organization_id, new.source_meta);
  if camp is not null then
    update public.contacts set campaign_id = camp
     where organization_id = new.organization_id and id = new.contact_id and campaign_id is null;
  end if;
  return null;
end $$;
create trigger lead_campaign after insert on public.leads
  for each row execute function app.lead_campaign_on_insert();

-- Mensagem do cliente com "#codigo" que abre um contato (sem outra dele nas 12 h anteriores).
create or replace function app.message_campaign_on_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  contact uuid;
  camp uuid;
begin
  if new.direction <> 'in' or new.body is null or position('#' in new.body) = 0 then
    return null;
  end if;
  select cv.contact_id into contact from public.conversations cv
   where cv.organization_id = new.organization_id and cv.id = new.conversation_id;
  if contact is null
     or exists (select 1 from public.contacts ct where ct.organization_id = new.organization_id and ct.id = contact and ct.campaign_id is not null)
     or exists (select 1 from public.messages m
                 where m.organization_id = new.organization_id and m.conversation_id = new.conversation_id
                   and m.direction = 'in' and m.id <> new.id
                   and m.created_at > new.created_at - interval '12 hours') then
    return null;
  end if;
  camp := app.campaign_from_text(new.organization_id, new.body);
  if camp is not null then
    update public.contacts set campaign_id = camp
     where organization_id = new.organization_id and id = contact and campaign_id is null;
  end if;
  return null;
end $$;
create trigger message_campaign after insert on public.messages
  for each row execute function app.message_campaign_on_insert();
