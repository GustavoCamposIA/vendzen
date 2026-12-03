-- Renome Leadify → Vendzen (ADR 0027).
-- As migrations antigas ficam como estão (histórico); esta leva bancos já criados aos nomes novos:
--   * claims vzn_org / vzn_max_role (o código novo manda estes);
--   * canais de NOTIFY vendzen_jobs / vendzen_events;
--   * modelo de captação formulario_vendzen;
--   * chave do advisory lock da primeira empresa.
-- Compatível com o código anterior (ADR 0025): as funções de RLS ainda aceitam os claims lfy_*
-- se os novos não vierem, para um web antigo não perder o filtro de organização nem o teto de
-- papel do token durante a troca de imagens. Tirar o fallback numa migration futura.

create or replace function app.crm_full_org_ids()
returns uuid[]
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(array_agg(m.organization_id), '{}')
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.user_id = auth.uid()
    and m.status = 'active'
    and (coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')) is null
         or m.organization_id::text = coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')))
    and (m.role <> 'agent' or o.agents_see_all)
$$;

create or replace function app.user_org_ids()
returns uuid[]
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(array_agg(m.organization_id), '{}')
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.user_id = auth.uid()
    and m.status = 'active'
    and (coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')) is null
         or m.organization_id::text = coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')))
$$;

create or replace function app.org_role(org uuid)
returns public.org_role
language sql
stable security definer
set search_path to ''
as $$
  select least(m.role, coalesce(coalesce(app.jwt_claim('vzn_max_role'), app.jwt_claim('lfy_max_role'))::public.org_role,
                                'admin'))
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.organization_id = org
    and m.user_id = auth.uid()
    and m.status = 'active'
    and (coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')) is null
         or org::text = coalesce(app.jwt_claim('vzn_org'), app.jwt_claim('lfy_org')))
$$;

-- Tempo real (ADR 0011) e fila (ADR 0003): o web e o worker novos escutam os canais novos. Um
-- worker antigo ainda acha os jobs pela varredura periódica.
create or replace function app.emit_signal(p_org uuid, p_kind text, p_id uuid, p_extra jsonb default '{}'::jsonb)
returns void
language sql
set search_path to ''
as $$
  select pg_notify('vendzen_events',
                   (jsonb_build_object('org', p_org, 'kind', p_kind, 'id', p_id) || coalesce(p_extra, '{}'))::text)
$$;

create or replace function app.notify_jobs()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  perform pg_notify('vendzen_jobs', coalesce(new.type, ''));
  return null;
end $$;

-- Captação (ADR 0022): o modelo pronto passa a se chamar formulario_vendzen. O antigo continua
-- aceito na restrição para o código anterior; as fontes existentes migram agora.
alter table public.webhook_sources drop constraint webhook_sources_template_check;
update public.webhook_sources set template = 'formulario_vendzen' where template = 'formulario_leadify';
alter table public.webhook_sources add constraint webhook_sources_template_check
  check (template in ('formulario_vendzen', 'formulario_leadify', 'generico', 'elementor', 'typeform', 'rdstation'));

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
