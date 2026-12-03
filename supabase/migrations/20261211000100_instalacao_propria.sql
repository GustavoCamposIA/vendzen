-- Fase 5d — instalação própria (ADR 0026).
-- Numa instalação de uma empresa só, quem achar o domínio não pode criar uma empresa no servidor.
--   platform_settings.org_creation_open = false → só cria empresa o platform admin ou, enquanto
--   não existir nenhuma, a primeira conta. O resto entra por convite.
--   platform_settings.signup_enabled = false → só cria conta quem tem convite pendente (ou a
--   primeira conta da instalação). O app confere no /cadastrar; a regra que protege os dados é a
--   da empresa, aqui no banco (uma conta sem empresa não vê nada).
-- Compatível com o código anterior: coluna nova com default que mantém o comportamento de hoje.

alter table public.platform_settings
  add column org_creation_open boolean not null default true;

create or replace function public.create_organization(p_name text, p_slug text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  base text;
  candidate text;
  org_id uuid;
  limit_orgs int;
  creation_open boolean;
begin
  if uid is null then
    raise exception 'Não autenticado' using errcode = '42501';
  end if;
  select max_orgs_per_user, org_creation_open into limit_orgs, creation_open from public.platform_settings;
  if not creation_open and not app.is_platform_admin() then
    -- Serializa a "primeira empresa": duas contas ao mesmo tempo não criam duas.
    perform pg_advisory_xact_lock(hashtext('leadify:primeira-organizacao'));
    if exists (select 1 from public.organizations) then
      raise exception 'Criação de empresas restrita' using errcode = 'P0001', hint = 'org_creation_closed';
    end if;
  end if;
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

  perform app.seed_default_crm(org_id);
  return org_id;
end $$;

-- O app pergunta antes de mostrar o formulário (a função acima continua sendo a regra).
create or replace function public.can_create_organization()
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and ((select org_creation_open from public.platform_settings)
          or app.is_platform_admin()
          or not exists (select 1 from public.organizations));
$$;

revoke execute on function public.can_create_organization() from public, anon;
grant execute on function public.can_create_organization() to authenticated, service_role;
