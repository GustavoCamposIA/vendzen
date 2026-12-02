-- =============================================================================
-- Leadify · Fase 1 · Fundação: tenants, papéis, RLS, convites, tokens, auditoria
-- Convenções: docs/adr/0002 (contexto de tenant) e CLAUDE.md.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;
create extension if not exists unaccent with schema extensions;

create schema if not exists app;
comment on schema app is 'Funções internas do Leadify (RLS, auditoria, utilidades). Não exposto na API.';
grant usage on schema app to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Utilidades
-- -----------------------------------------------------------------------------

-- UUID v7 (ordenável por tempo). Postgres 17 ainda não tem uuidv7() nativo.
create or replace function app.uuid_v7() returns uuid
language plpgsql volatile set search_path = '' as $$
declare
  ts_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  b bytea := extensions.gen_random_bytes(16);
begin
  b := set_byte(b, 0, ((ts_ms >> 40) & 255)::int);
  b := set_byte(b, 1, ((ts_ms >> 32) & 255)::int);
  b := set_byte(b, 2, ((ts_ms >> 24) & 255)::int);
  b := set_byte(b, 3, ((ts_ms >> 16) & 255)::int);
  b := set_byte(b, 4, ((ts_ms >> 8) & 255)::int);
  b := set_byte(b, 5, (ts_ms & 255)::int);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112); -- versão 7
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128); -- variante RFC 4122
  return encode(b, 'hex')::uuid;
end $$;

create or replace function app.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Lê um claim do JWT da requisição (gravado pelo PostgREST/Realtime ou por withUser()).
create or replace function app.jwt_claim(claim text) returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> claim
$$;

-- -----------------------------------------------------------------------------
-- Tipos
-- -----------------------------------------------------------------------------

-- A ordem dos valores define a hierarquia: viewer < agent < manager < admin.
create type public.org_role as enum ('viewer', 'agent', 'manager', 'admin');
create type public.actor_kind as enum ('user', 'ai_agent', 'automation', 'api_token', 'system');

-- -----------------------------------------------------------------------------
-- Tabelas de plataforma (não pertencem a um tenant)
-- -----------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email extensions.citext,          -- espelho de auth.users.email (visível a quem divide organização)
  full_name text not null default '' check (char_length(full_name) <= 120),
  avatar_path text,
  locale text not null default 'pt-BR',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.platform_settings (
  id boolean primary key default true check (id),
  signup_enabled boolean not null default true,
  mfa_required_for_admins boolean not null default true,
  max_orgs_per_user int not null default 5 check (max_orgs_per_user > 0),
  updated_at timestamptz not null default now()
);
insert into public.platform_settings default values;

create table public.mfa_recovery_codes (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.mfa_recovery_codes (user_id);

create table public.trusted_devices (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique,
  label text not null default '',
  last_used_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.trusted_devices (user_id);

-- -----------------------------------------------------------------------------
-- Tenants e membros
-- -----------------------------------------------------------------------------

create table public.organizations (
  id uuid primary key default app.uuid_v7(),
  name text not null check (char_length(name) between 2 and 120),
  slug extensions.citext not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$'),
  timezone text not null default 'America/Sao_Paulo',
  currency char(3) not null default 'BRL',
  locale text not null default 'pt-BR',
  mfa_required boolean not null default false,
  media_retention_days int not null default 365 check (media_retention_days between 7 and 3650),
  branding jsonb not null default '{}',
  onboarding jsonb not null default '{}',
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.organization_members (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'agent',
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);
create index on public.organization_members (user_id) where status = 'active';

create table public.invitations (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  email extensions.citext not null,
  role public.org_role not null default 'agent',
  token_hash text not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.invitations (organization_id, created_at desc);
-- Um convite pendente por e-mail por organização.
create unique index invitations_one_pending
  on public.invitations (organization_id, email)
  where accepted_at is null and revoked_at is null;

create table public.api_tokens (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  prefix text not null unique,
  token_hash text not null unique,
  max_role public.org_role not null default 'agent',
  scopes text[] not null default '{}',
  daily_request_limit int check (daily_request_limit is null or daily_request_limit > 0),
  created_by uuid not null references auth.users (id) on delete cascade,
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.api_tokens (organization_id, created_at desc);

create table public.idempotency_keys (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  scope text not null,          -- rota + ator
  key text not null check (char_length(key) between 1 and 255),
  request_hash text not null,
  status text not null default 'processing' check (status in ('processing', 'completed')),
  response_status int,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  unique (organization_id, scope, key)
);
create index on public.idempotency_keys (expires_at);

-- updated_at automático
do $$
declare t text;
begin
  foreach t in array array['profiles', 'platform_settings', 'organizations', 'organization_members',
                           'invitations', 'api_tokens']
  loop
    execute format('create trigger touch_updated_at before update on public.%I
                    for each row execute function app.touch_updated_at()', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Funções de RLS
-- Os claims lfy_org (organização ativa) e lfy_max_role (teto de um API token)
-- só RESTRINGEM: mesmo forjados, nunca ampliam acesso.
-- -----------------------------------------------------------------------------

create or replace function app.user_org_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.organization_id), '{}')
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.user_id = auth.uid()
    and m.status = 'active'
    and (app.jwt_claim('lfy_org') is null or m.organization_id::text = app.jwt_claim('lfy_org'))
$$;

create or replace function app.org_role(org uuid) returns public.org_role
language sql stable security definer set search_path = '' as $$
  select least(m.role, coalesce(app.jwt_claim('lfy_max_role')::public.org_role, 'admin'))
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.organization_id = org
    and m.user_id = auth.uid()
    and m.status = 'active'
    and (app.jwt_claim('lfy_org') is null or org::text = app.jwt_claim('lfy_org'))
$$;

create or replace function app.has_role(org uuid, min_role public.org_role) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.org_role(org) >= min_role, false)
$$;

create or replace function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

grant execute on function app.uuid_v7(), app.jwt_claim(text), app.user_org_ids(),
  app.org_role(uuid), app.has_role(uuid, public.org_role), app.is_platform_admin()
  to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Regras de integridade de membros
-- -----------------------------------------------------------------------------

create or replace function app.guard_last_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Exclusão em cascata da própria organização: nada a proteger.
  if not exists (select 1 from public.organizations where id = old.organization_id) then
    return coalesce(new, old);
  end if;
  if old.role = 'admin' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'admin' or new.status <> 'active') then
    if not exists (
      select 1 from public.organization_members m
      where m.organization_id = old.organization_id and m.role = 'admin'
        and m.status = 'active' and m.id <> old.id
    ) then
      raise exception 'A organização precisa de ao menos um admin ativo.'
        using errcode = 'P0001', hint = 'last_admin';
    end if;
  end if;
  return coalesce(new, old);
end $$;

create trigger guard_last_admin before update or delete on public.organization_members
  for each row execute function app.guard_last_admin();

-- Membro removido ou desativado perde os API tokens que criou naquela organização.
create or replace function app.revoke_tokens_of_departed_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.status <> 'active' then
    update public.api_tokens
       set revoked_at = now()
     where organization_id = old.organization_id
       and created_by = old.user_id
       and revoked_at is null;
  end if;
  return coalesce(new, old);
end $$;

create trigger revoke_tokens_of_departed_member after update of status or delete on public.organization_members
  for each row execute function app.revoke_tokens_of_departed_member();

-- Perfil criado junto com o usuário do Auth; e-mail mantido em sincronia.
create or replace function app.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(left(new.raw_user_meta_data ->> 'full_name', 120), ''))
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_user();

create or replace function app.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;

create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function app.handle_user_email_change();

-- -----------------------------------------------------------------------------
-- Auditoria append-only (particionada por mês, retenção de 5 anos)
-- -----------------------------------------------------------------------------

create table public.audit_log (
  id uuid not null default app.uuid_v7(),
  organization_id uuid,               -- null = evento de plataforma
  occurred_at timestamptz not null default now(),
  actor_kind public.actor_kind not null,
  actor_id uuid,
  action text not null,               -- insert | update | delete | <dominio>.<evento>
  entity text not null,
  entity_id uuid,
  diff jsonb not null default '{}',
  request_id text,
  ip inet,
  primary key (id, occurred_at)
) partition by range (occurred_at);

create table public.audit_log_default partition of public.audit_log default;
create index on public.audit_log (organization_id, occurred_at desc);
create index on public.audit_log (entity, entity_id);

create or replace function app.ensure_audit_partitions(months_ahead int default 3) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m date := date_trunc('month', now())::date;
  last date := (date_trunc('month', now()) + make_interval(months => months_ahead))::date;
  part text;
begin
  while m <= last loop
    part := format('audit_log_%s', to_char(m, 'YYYY_MM'));
    if to_regclass('public.' || part) is null then
      execute format('create table public.%I partition of public.audit_log for values from (%L) to (%L)',
                     part, m, (m + interval '1 month')::date);
    end if;
    m := (m + interval '1 month')::date;
  end loop;
end $$;

select app.ensure_audit_partitions(3);

-- Append-only: ninguém altera nem apaga linhas (retenção é feita derrubando partições antigas).
create or replace function app.audit_log_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'audit_log é append-only' using errcode = 'P0001', hint = 'audit_immutable';
end $$;

create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function app.audit_log_immutable();

-- Colunas que nunca vão para o diff.
create or replace function app.audit_redact(j jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, case when k ~ '(_hash|_enc|password|secret)$' then '"[redacted]"'::jsonb else v end), '{}')
  from jsonb_each(j) as e(k, v)
$$;

create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
  org uuid;
  d jsonb;
  actor_kind_setting text := nullif(current_setting('app.actor_kind', true), '');
begin
  org := case when tg_table_name = 'organizations' then (rec ->> 'id')::uuid
              else (rec ->> 'organization_id')::uuid end;

  if tg_op = 'INSERT' then
    d := app.audit_redact(to_jsonb(new));
  elsif tg_op = 'DELETE' then
    d := app.audit_redact(to_jsonb(old));
  else
    select coalesce(jsonb_object_agg(n.key, jsonb_build_array(o.value, n.value)), '{}')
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

-- Evento de domínio registrado pela aplicação (login, exportação, etc.).
-- O ator é sempre o usuário da sessão; só registra em organizações das quais ele é membro.
create or replace function public.log_event(p_org uuid, p_action text, p_entity text, p_entity_id uuid, p_diff jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_org is not null and not (p_org = any (app.user_org_ids())) then
    raise exception 'Sem acesso à organização' using errcode = '42501';
  end if;
  insert into public.audit_log (organization_id, actor_kind, actor_id, action, entity, entity_id, diff, request_id)
  values (p_org,
          coalesce(nullif(current_setting('app.actor_kind', true), '')::public.actor_kind, 'user'),
          coalesce(nullif(current_setting('app.actor_id', true), '')::uuid, auth.uid()),
          p_action, p_entity, p_entity_id, app.audit_redact(coalesce(p_diff, '{}')),
          nullif(current_setting('app.request_id', true), ''));
end $$;

do $$
declare t text;
begin
  foreach t in array array['organizations', 'organization_members', 'invitations', 'api_tokens', 'platform_admins']
  loop
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function app.audit_row()', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Operações atômicas (RPC)
-- -----------------------------------------------------------------------------

create or replace function app.slugify(txt text) returns text
language sql stable set search_path = '' as $$
  select trim(both '-' from left(regexp_replace(lower(extensions.unaccent(txt)), '[^a-z0-9]+', '-', 'g'), 48))
$$;

create or replace function public.create_organization(p_name text, p_slug text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  base text;
  candidate text;
  org_id uuid;
  limit_orgs int;
begin
  if uid is null then
    raise exception 'Não autenticado' using errcode = '42501';
  end if;
  select max_orgs_per_user into limit_orgs from public.platform_settings;
  if (select count(*) from public.organizations where created_by = uid) >= limit_orgs then
    raise exception 'Limite de organizações por usuário atingido' using errcode = 'P0001', hint = 'org_limit';
  end if;

  base := coalesce(nullif(app.slugify(coalesce(p_slug, p_name)), ''), 'org');
  candidate := base;
  while exists (select 1 from public.organizations where slug = candidate) loop
    candidate := left(base, 41) || '-' || substr(md5(random()::text), 1, 6);
  end loop;

  insert into public.organizations (name, slug, created_by)
  values (trim(p_name), candidate, uid)
  returning id into org_id;

  insert into public.organization_members (organization_id, user_id, role)
  values (org_id, uid, 'admin');

  return org_id;
end $$;

create or replace function public.accept_invitation(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  user_email text;
  inv public.invitations;
begin
  if uid is null then
    raise exception 'Não autenticado' using errcode = '42501';
  end if;
  select email into user_email from auth.users where id = uid;

  select * into inv from public.invitations
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
   for update;

  if inv.id is null or inv.revoked_at is not null or inv.accepted_at is not null or inv.expires_at < now() then
    raise exception 'Convite inválido ou expirado' using errcode = 'P0001', hint = 'invitation_invalid';
  end if;
  if lower(inv.email::text) <> lower(user_email) then
    raise exception 'Este convite foi enviado para outro e-mail' using errcode = 'P0001', hint = 'invitation_email_mismatch';
  end if;

  insert into public.organization_members (organization_id, user_id, role)
  values (inv.organization_id, uid, inv.role)
  on conflict (organization_id, user_id) do update
    set role = greatest(public.organization_members.role, excluded.role), status = 'active';

  update public.invitations set accepted_at = now(), accepted_by = uid where id = inv.id;
  return inv.organization_id;
end $$;

revoke execute on function public.create_organization(text, text), public.accept_invitation(text),
  public.log_event(uuid, text, text, uuid, jsonb) from public, anon;
grant execute on function public.create_organization(text, text), public.accept_invitation(text),
  public.log_event(uuid, text, text, uuid, jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- RLS + grants explícitos (auto_expose_new_tables = false)
-- -----------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.platform_admins enable row level security;
alter table public.platform_settings enable row level security;
alter table public.mfa_recovery_codes enable row level security;
alter table public.trusted_devices enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.invitations enable row level security;
alter table public.api_tokens enable row level security;
alter table public.idempotency_keys enable row level security;
alter table public.audit_log enable row level security;

grant all on all tables in schema public to service_role;

-- profiles: o próprio usuário e quem divide organização com ele
grant select, update (full_name, avatar_path, locale) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or exists (
    select 1 from public.organization_members m
    where m.user_id = profiles.id and m.organization_id = any ((select app.user_org_ids())::uuid[])
  )
  or (select app.is_platform_admin())
);
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- platform_admins / platform_settings: leitura só para platform admins
grant select on public.platform_admins, public.platform_settings to authenticated;
create policy platform_admins_select on public.platform_admins for select to authenticated
  using (user_id = auth.uid() or (select app.is_platform_admin()));
create policy platform_settings_select on public.platform_settings for select to authenticated
  using ((select app.is_platform_admin()));

-- trusted_devices: o usuário vê e revoga os próprios; criação só pelo servidor
grant select, update (revoked_at) on public.trusted_devices to authenticated;
create policy trusted_devices_own on public.trusted_devices for select to authenticated using (user_id = auth.uid());
create policy trusted_devices_revoke on public.trusted_devices for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- mfa_recovery_codes: só servidor (service_role). Sem grants para authenticated.

-- organizations
grant select, update (name, timezone, currency, locale, mfa_required, media_retention_days, branding, onboarding)
  on public.organizations to authenticated;
create policy organizations_select on public.organizations for select to authenticated
  using (id = any ((select app.user_org_ids())::uuid[]));
create policy organizations_update on public.organizations for update to authenticated
  using (app.has_role(id, 'admin')) with check (app.has_role(id, 'admin'));

-- organization_members
grant select, update (role, status), delete on public.organization_members to authenticated;
create policy members_select on public.organization_members for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]));
create policy members_update on public.organization_members for update to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));
create policy members_delete on public.organization_members for delete to authenticated
  using (app.has_role(organization_id, 'admin') or user_id = auth.uid());

-- invitations: manager+ convida até o próprio papel; token_hash nunca é legível
grant select (id, organization_id, email, role, invited_by, expires_at, accepted_at, accepted_by, revoked_at, created_at, updated_at)
  on public.invitations to authenticated;
grant insert (organization_id, email, role, token_hash, invited_by, expires_at) on public.invitations to authenticated;
grant update (revoked_at) on public.invitations to authenticated;
create policy invitations_select on public.invitations for select to authenticated
  using (app.has_role(organization_id, 'manager'));
create policy invitations_insert on public.invitations for insert to authenticated
  with check (app.has_role(organization_id, 'manager') and role <= app.org_role(organization_id) and invited_by = auth.uid());
create policy invitations_revoke on public.invitations for update to authenticated
  using (app.has_role(organization_id, 'manager')) with check (app.has_role(organization_id, 'manager'));

-- api_tokens: admin gerencia; token_hash nunca é legível
grant select (id, organization_id, name, prefix, max_role, scopes, daily_request_limit, created_by, last_used_at, expires_at, revoked_at, created_at, updated_at)
  on public.api_tokens to authenticated;
grant insert (organization_id, name, prefix, token_hash, max_role, scopes, daily_request_limit, created_by, expires_at)
  on public.api_tokens to authenticated;
grant update (name, revoked_at) on public.api_tokens to authenticated;
create policy api_tokens_select on public.api_tokens for select to authenticated
  using (app.has_role(organization_id, 'admin'));
create policy api_tokens_insert on public.api_tokens for insert to authenticated
  with check (app.has_role(organization_id, 'admin') and created_by = auth.uid());
create policy api_tokens_update on public.api_tokens for update to authenticated
  using (app.has_role(organization_id, 'admin')) with check (app.has_role(organization_id, 'admin'));

-- idempotency_keys: só servidor (service_role).

-- audit_log: manager+ lê a da própria organização; platform admin lê tudo; ninguém escreve direto
grant select on public.audit_log to authenticated;
revoke insert, update, delete, truncate on public.audit_log from authenticated, anon, service_role;
grant insert on public.audit_log to service_role;
create policy audit_select on public.audit_log for select to authenticated using (
  (organization_id is not null and app.has_role(organization_id, 'manager'))
  or (select app.is_platform_admin())
);
