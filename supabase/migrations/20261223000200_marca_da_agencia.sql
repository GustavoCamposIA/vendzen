-- =============================================================================
-- Fase 12c · Marca da agência na instalação (ADR 0043, decisão 4)
-- O nome que aparece na barra lateral, no título da aba, no login e no relatório do cliente.
-- Uma marca por instalação (não por clínica). O app lê por service role (a RLS da tabela só
-- mostra a linha ao platform admin); só o platform admin muda, também por service role.
-- Compatível com o código anterior: colunas novas com padrão que mantém o nome de hoje.
-- =============================================================================

alter table public.platform_settings
  add column brand_name text not null default 'Vendzen' check (char_length(brand_name) between 1 and 40),
  add column brand_tagline text not null default '' check (char_length(brand_tagline) <= 120);

-- -----------------------------------------------------------------------------
-- Agência cria quantas clínicas precisar: o limite por usuário (anti-abuso) não vale para o
-- platform admin. O resto da regra é a mesma da Fase 5d.
-- -----------------------------------------------------------------------------
create or replace function public.create_organization(p_name text, p_slug text default null)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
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
    perform pg_advisory_xact_lock(hashtext('vendzen:primeira-organizacao'));
    if exists (select 1 from public.organizations) then
      raise exception 'Criação de empresas restrita' using errcode = 'P0001', hint = 'org_creation_closed';
    end if;
  end if;
  if not app.is_platform_admin() and (select count(*) from public.organizations where created_by = uid) >= limit_orgs then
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
