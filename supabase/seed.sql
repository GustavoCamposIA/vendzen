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

-- =============================================================================
-- Fase 2 · CRM. Funil padrão + dados de exemplo nos dois tenants.
-- IDs fixos (c… contatos, d… leads, e… empresas) para os testes de banco.
-- =============================================================================

select app.seed_default_crm('00000000-0000-4000-b000-00000000000a');
select app.seed_default_crm('00000000-0000-4000-b000-00000000000b');

-- Vocabulário por nicho.
update public.pipelines set name = 'Atendimentos', slug = 'atendimentos',
  vocabulary = '{"lead_singular":"Paciente","lead_plural":"Pacientes","won":"Agendado","lost":"Desistiu"}'
 where organization_id = '00000000-0000-4000-b000-00000000000a';
update public.pipelines set name = 'Vendas de imóveis', slug = 'vendas-imoveis',
  vocabulary = '{"lead_singular":"Comprador","lead_plural":"Compradores","won":"Fechado","lost":"Perdido"}'
 where organization_id = '00000000-0000-4000-b000-00000000000b';

insert into public.tags (organization_id, name, color) values
  ('00000000-0000-4000-b000-00000000000a', 'implante', 'blue'),
  ('00000000-0000-4000-b000-00000000000a', 'retorno', 'green'),
  ('00000000-0000-4000-b000-00000000000b', 'investidor', 'violet'),
  ('00000000-0000-4000-b000-00000000000b', 'primeiro-imovel', 'amber');

insert into public.custom_field_defs (organization_id, entity, key, label, type, options, position) values
  ('00000000-0000-4000-b000-00000000000a', 'contact', 'convenio', 'Convênio', 'select', '["Particular","Amil","Bradesco Saúde","SulAmérica"]', 0),
  ('00000000-0000-4000-b000-00000000000a', 'lead', 'procedimento', 'Procedimento', 'text', '[]', 0),
  ('00000000-0000-4000-b000-00000000000b', 'contact', 'renda_mensal', 'Renda mensal (R$)', 'number', '[]', 0),
  ('00000000-0000-4000-b000-00000000000b', 'lead', 'bairro', 'Bairro de interesse', 'text', '[]', 0);

insert into public.contacts (id, organization_id, name, phone_e164, email, tags, owner_user_id, source, custom_fields) values
  ('00000000-0000-4000-c000-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Marina Costa',   '+5511987650001', 'marina@exemplo.test', '{implante}', '00000000-0000-4000-a000-0000000000a3', 'manual', '{"convenio":"Particular"}'),
  ('00000000-0000-4000-c000-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'José Pereira',   '+5511987650002', null,                  '{retorno}',  '00000000-0000-4000-a000-0000000000a2', 'manual', '{"convenio":"Amil"}'),
  ('00000000-0000-4000-c000-0000000000a3', '00000000-0000-4000-b000-00000000000a', 'Luiza Andrade',  '+5511987650003', 'luiza@exemplo.test',  '{}',         null,                                   'import', '{}'),
  ('00000000-0000-4000-c000-0000000000a4', '00000000-0000-4000-b000-00000000000a', 'Carlos Mendes',  '+5511987650004', null,                  '{implante}', '00000000-0000-4000-a000-0000000000a3', 'manual', '{}'),
  ('00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Rafael Lima',    '+5521998760001', 'rafael@exemplo.test', '{investidor}', '00000000-0000-4000-a000-0000000000b3', 'manual', '{"renda_mensal":25000}'),
  ('00000000-0000-4000-c000-0000000000b2', '00000000-0000-4000-b000-00000000000b', 'Fernanda Souza', '+5521998760002', null,                  '{primeiro-imovel}', null,                             'manual', '{}'),
  ('00000000-0000-4000-c000-0000000000b3', '00000000-0000-4000-b000-00000000000b', 'Paulo Ribeiro',  '+5521998760003', null,                  '{}',         '00000000-0000-4000-a000-0000000000b2', 'import', '{}');

insert into public.contact_phones (organization_id, contact_id, phone_e164, label) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a1', '+551130000001', 'trabalho'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-c000-0000000000b1', '+552130000001', 'trabalho');

insert into public.companies (id, organization_id, name, legal_name) values
  ('00000000-0000-4000-e000-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Metalúrgica Paulista', 'Metalúrgica Paulista Ltda'),
  ('00000000-0000-4000-e000-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Construtora Atlântica', 'Construtora Atlântica S.A.');

insert into public.company_people (organization_id, company_id, contact_id, role_title, is_primary) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-e000-0000000000a1', '00000000-0000-4000-c000-0000000000a4', 'RH', true),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-e000-0000000000b1', '00000000-0000-4000-c000-0000000000b3', 'Diretor', true);

-- Plano de tarefas: ao entrar em "Proposta", criar "Enviar proposta" para o responsável.
insert into public.stage_task_plans (organization_id, stage_id, title, due_in_days, priority)
select s.organization_id, s.id, 'Enviar proposta', 1, 'high'
  from public.stages s where s.name = 'Proposta';

-- Leads (rank: chaves de fractional indexing já ordenadas).
insert into public.leads (id, organization_id, pipeline_id, stage_id, contact_id, title, rank, value_cents, owner_user_id, created_by)
select v.id::uuid, v.org::uuid, s.pipeline_id, s.id, v.contact::uuid, v.title, v.rank, v.value, v.owner::uuid, v.owner::uuid
  from (values
    ('00000000-0000-4000-d000-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Novo',        '00000000-0000-4000-c000-0000000000a1', 'Implante unitário',    'a0',   450000, '00000000-0000-4000-a000-0000000000a3'),
    ('00000000-0000-4000-d000-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'Qualificado', '00000000-0000-4000-c000-0000000000a2', 'Clareamento',          'a0',    90000, '00000000-0000-4000-a000-0000000000a2'),
    ('00000000-0000-4000-d000-0000000000a3', '00000000-0000-4000-b000-00000000000a', 'Novo',        '00000000-0000-4000-c000-0000000000a3', 'Avaliação ortodontia', 'a1',    30000, null),
    ('00000000-0000-4000-d000-0000000000a4', '00000000-0000-4000-b000-00000000000a', 'Negociação',  '00000000-0000-4000-c000-0000000000a4', 'Protocolo completo',   'a0',  2800000, '00000000-0000-4000-a000-0000000000a3'),
    ('00000000-0000-4000-d000-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Qualificado', '00000000-0000-4000-c000-0000000000b1', 'Apartamento Barra',    'a0', 125000000, '00000000-0000-4000-a000-0000000000b3'),
    ('00000000-0000-4000-d000-0000000000b2', '00000000-0000-4000-b000-00000000000b', 'Novo',        '00000000-0000-4000-c000-0000000000b2', 'Studio Botafogo',      'a0',  68000000, null),
    ('00000000-0000-4000-d000-0000000000b3', '00000000-0000-4000-b000-00000000000b', 'Proposta',    '00000000-0000-4000-c000-0000000000b3', 'Sala comercial',       'a0',  45000000, '00000000-0000-4000-a000-0000000000b2')
  ) as v(id, org, stage, contact, title, rank, value, owner)
  join public.stages s on s.organization_id = v.org::uuid and s.name = v.stage;

insert into public.lead_notes (organization_id, lead_id, body, author_id) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-d000-0000000000a1', 'Prefere atendimento à tarde.', '00000000-0000-4000-a000-0000000000a3'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-d000-0000000000b1', 'Quer 3 quartos com vaga.', '00000000-0000-4000-a000-0000000000b3');

-- Um anexo fictício por tenant (o arquivo não existe no Storage; só para os testes de banco).
insert into public.lead_attachments (organization_id, lead_id, storage_path, file_name, mime_type, size_bytes, uploaded_by) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-d000-0000000000a1', 'seed/a/raio-x.pdf', 'raio-x.pdf', 'application/pdf', 1024, '00000000-0000-4000-a000-0000000000a3'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-d000-0000000000b1', 'seed/b/planta.pdf', 'planta.pdf', 'application/pdf', 2048, '00000000-0000-4000-a000-0000000000b3');

insert into public.tasks (organization_id, title, due_at, priority, lead_id, contact_id, assignee_user_id, created_by, recurrence) values
  ('00000000-0000-4000-b000-00000000000a', 'Ligar para confirmar avaliação', now() + interval '1 day', 'normal',
   '00000000-0000-4000-d000-0000000000a3', '00000000-0000-4000-c000-0000000000a3', null, '00000000-0000-4000-a000-0000000000a2', null),
  ('00000000-0000-4000-b000-00000000000a', 'Revisar agenda da semana', now() + interval '2 days', 'low',
   null, null, '00000000-0000-4000-a000-0000000000a2', '00000000-0000-4000-a000-0000000000a2', 'FREQ=WEEKLY;BYDAY=MO'),
  ('00000000-0000-4000-b000-00000000000b', 'Agendar visita', now() - interval '1 day', 'high',
   '00000000-0000-4000-d000-0000000000b1', '00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-a000-0000000000b3', '00000000-0000-4000-a000-0000000000b3', null);

insert into public.imports (organization_id, file_name, file_size, headers, status, total_rows, processed_rows, created_count, created_by, finished_at) values
  ('00000000-0000-4000-b000-00000000000a', 'pacientes.csv', 120, '{nome,telefone}', 'done', 1, 1, 1, '00000000-0000-4000-a000-0000000000a2', now()),
  ('00000000-0000-4000-b000-00000000000b', 'clientes.csv', 120, '{nome,telefone}', 'done', 1, 1, 1, '00000000-0000-4000-a000-0000000000b2', now());

insert into public.jobs (organization_id, type, payload, status, attempts, finished_at) values
  ('00000000-0000-4000-b000-00000000000a', 'contacts.import', '{}', 'done', 1, now()),
  ('00000000-0000-4000-b000-00000000000b', 'contacts.import', '{}', 'done', 1, now());
