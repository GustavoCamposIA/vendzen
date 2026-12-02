-- =============================================================================
-- Seed de DESENVOLVIMENTO (supabase db reset). Nunca rodar em produção.
-- Senha de todos os usuários de teste: Leadify-dev-123
-- Tenants: "Clínica Sorriso" (A) e "Imobiliária Horizonte" (B), com os 4 papéis cada.
-- IDs fixos para os testes de isolamento (packages/db/test).
-- =============================================================================

create or replace function pg_temp.seed_user(p_id uuid, p_email text, p_name text) returns void
language plpgsql as $$
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change,
                          email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', p_id, 'authenticated', 'authenticated', p_email,
          extensions.crypt('Leadify-dev-123', extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', p_name), now(), now(),
          '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), p_id, p_id::text, 'email',
          jsonb_build_object('sub', p_id::text, 'email', p_email, 'email_verified', true), now(), now(), now());
end $$;

select pg_temp.seed_user('00000000-0000-4000-a000-000000000001', 'plataforma@leadify.test', 'Admin da Plataforma');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000a1', 'admin@sorriso.test',   'Ana Admin (Sorriso)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000a2', 'gerente@sorriso.test', 'Gabriel Gerente (Sorriso)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000a3', 'atendente@sorriso.test','Alice Atendente (Sorriso)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000a4', 'leitor@sorriso.test',  'Vitor Leitor (Sorriso)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000b1', 'admin@horizonte.test',   'Bruno Admin (Horizonte)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000b2', 'gerente@horizonte.test', 'Beatriz Gerente (Horizonte)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000b3', 'atendente@horizonte.test','Bianca Atendente (Horizonte)');
select pg_temp.seed_user('00000000-0000-4000-a000-0000000000b4', 'leitor@horizonte.test',  'Benedito Leitor (Horizonte)');

insert into public.platform_admins (user_id) values ('00000000-0000-4000-a000-000000000001');
-- Em desenvolvimento, MFA de platform admin fica opcional para facilitar os testes.
update public.platform_settings set mfa_required_for_admins = false;

insert into public.organizations (id, name, slug, created_by) values
  ('00000000-0000-4000-b000-00000000000a', 'Clínica Sorriso', 'clinica-sorriso', '00000000-0000-4000-a000-0000000000a1'),
  ('00000000-0000-4000-b000-00000000000b', 'Imobiliária Horizonte', 'imobiliaria-horizonte', '00000000-0000-4000-a000-0000000000b1');

insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a1', 'admin'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2', 'manager'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a3', 'agent'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a4', 'viewer'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b1', 'admin'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2', 'manager'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b3', 'agent'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b4', 'viewer');

-- Fixtures mínimas para que TODA tabela com organization_id tenha linhas nos dois tenants
-- (o teste de isolamento exige isso; ao criar tabela nova, adicione linhas aqui).
insert into public.invitations (organization_id, email, role, token_hash, invited_by) values
  ('00000000-0000-4000-b000-00000000000a', 'novo@sorriso.test', 'agent', encode(extensions.digest('seed-invite-a', 'sha256'), 'hex'), '00000000-0000-4000-a000-0000000000a1'),
  ('00000000-0000-4000-b000-00000000000b', 'novo@horizonte.test', 'agent', encode(extensions.digest('seed-invite-b', 'sha256'), 'hex'), '00000000-0000-4000-a000-0000000000b1');

insert into public.api_tokens (organization_id, name, prefix, token_hash, max_role, created_by) values
  ('00000000-0000-4000-b000-00000000000a', 'Seed A', 'tok_seedA000', encode(extensions.digest('tok_seedA000_secret', 'sha256'), 'hex'), 'manager', '00000000-0000-4000-a000-0000000000a1'),
  ('00000000-0000-4000-b000-00000000000b', 'Seed B', 'tok_seedB000', encode(extensions.digest('tok_seedB000_secret', 'sha256'), 'hex'), 'manager', '00000000-0000-4000-a000-0000000000b1');

insert into public.idempotency_keys (organization_id, scope, key, request_hash, status) values
  ('00000000-0000-4000-b000-00000000000a', 'seed', 'seed-a', 'x', 'completed'),
  ('00000000-0000-4000-b000-00000000000b', 'seed', 'seed-b', 'x', 'completed');
