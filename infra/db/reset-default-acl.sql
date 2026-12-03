-- Leadify (ADR 0025) — só para o restore.sh, num banco recém-criado, ANTES do pg_restore.
-- O pg_dump grava os grants de cada objeto e os "default privileges" em relação ao padrão embutido
-- do Postgres (só o dono). Já a imagem do Supabase nasce com default privileges que dão tudo a
-- anon/authenticated/service_role. Sem este reset, as tabelas recriadas pelo pg_restore herdariam
-- esses grants largos (inclusive SELECT em colunas *_enc) e o dump não os tiraria.
-- Zerando os default privileges aqui, cada objeto volta exatamente com os grants do dump, e os
-- próprios default privileges da produção voltam no fim do pg_restore (vêm no dump).
do $$
declare
  d record;
  g record;
  kind text;
begin
  for d in
    select a.defaclrole, a.defaclnamespace, a.defaclobjtype, a.defaclacl
      from pg_default_acl a
  loop
    kind := case d.defaclobjtype
      when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions'
      when 'T' then 'types' when 'n' then 'schemas' end;
    -- No padrão global (sem schema) o dono fica com os próprios privilégios.
    for g in select distinct x.grantee from aclexplode(d.defaclacl) x
              where not (d.defaclnamespace = 0 and x.grantee = d.defaclrole) loop
      execute format(
        'alter default privileges for role %I %s revoke all on %s from %s',
        pg_get_userbyid(d.defaclrole),
        case when d.defaclnamespace = 0 then '' else format('in schema %I', d.defaclnamespace::regnamespace::text) end,
        kind,
        case when g.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(g.grantee)) end
      );
    end loop;
  end loop;
end
$$;
