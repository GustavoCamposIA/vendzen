-- =============================================================================
-- Seed de DESENVOLVIMENTO (supabase db reset). Nunca rodar em produção.
-- Senha de todos os usuários de teste: Vendzen-dev-123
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
          extensions.crypt('Vendzen-dev-123', extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', p_name), now(), now(),
          '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), p_id, p_id::text, 'email',
          jsonb_build_object('sub', p_id::text, 'email', p_email, 'email_verified', true), now(), now(), now());
end $$;

select pg_temp.seed_user('00000000-0000-4000-a000-000000000001', 'plataforma@vendzen.test', 'Admin da Plataforma');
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

-- =============================================================================
-- Fase 3a · WhatsApp e inbox. Números de exemplo (parados: não há WAHA pareado),
-- conversas e mensagens nos dois tenants. IDs f… = conexões, f1… = conversas.
-- O segredo do webhook é um valor de mentira: estes números não recebem webhook.
-- =============================================================================

insert into public.channel_sessions (id, organization_id, name, phone_e164, profile_name, status, webhook_secret_enc,
                                     entry_pipeline_id, entry_stage_id, create_lead_on_new_conversation, created_by)
select v.id::uuid, v.org::uuid, v.name, v.phone, v.profile, 'stopped', 'v1.seed.seed.seed', p.id, s.id, true, v.creator::uuid
  from (values
    ('00000000-0000-4000-f000-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Recepção', '+5511940000001', 'Clínica Sorriso', '00000000-0000-4000-a000-0000000000a1'),
    ('00000000-0000-4000-f000-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Plantão de vendas', '+5521940000001', 'Imobiliária Horizonte', '00000000-0000-4000-a000-0000000000b1')
  ) as v(id, org, name, phone, profile, creator)
  join public.pipelines p on p.organization_id = v.org::uuid and p.is_default
  join public.stages s on s.pipeline_id = p.id and s.position = 0;

insert into public.contact_identities (organization_id, contact_id, provider, external_id, display_name) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a1', 'waha', '5511987650001@c.us', 'Marina'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a2', 'waha', '5511987650002@c.us', 'José'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a3', 'waha', '5511987650003@c.us', 'Luiza'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-c000-0000000000b1', 'waha', '5521998760001@c.us', 'Rafael');

-- Marina: com o atendente. José: com o gerente (o atendente não vê). Luiza: na fila.
insert into public.conversations (id, organization_id, channel_session_id, contact_id, external_chat_id, status,
                                  assignee_kind, assignee_user_id) values
  ('00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f000-0000000000a1',
   '00000000-0000-4000-c000-0000000000a1', '5511987650001@c.us', 'open', 'user', '00000000-0000-4000-a000-0000000000a3'),
  ('00000000-0000-4000-f100-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f000-0000000000a1',
   '00000000-0000-4000-c000-0000000000a2', '5511987650002@c.us', 'open', 'user', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f100-0000000000a3', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f000-0000000000a1',
   '00000000-0000-4000-c000-0000000000a3', '5511987650003@c.us', 'open', null, null),
  ('00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f000-0000000000b1',
   '00000000-0000-4000-c000-0000000000b1', '5521998760001@c.us', 'open', 'user', '00000000-0000-4000-a000-0000000000b3');

insert into public.messages (organization_id, conversation_id, channel_session_id, direction, type, body, status,
                             sent_via, sent_by, external_id, sent_at) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-f000-0000000000a1',
   'in', 'text', 'Oi! Queria saber o valor do implante.', 'received', 'contact', null, 'seed_a1_1', now() - interval '50 minutes'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-f000-0000000000a1',
   'out', 'text', 'Olá, Marina! Depende da avaliação. Podemos agendar para quinta?', 'read', 'user',
   '00000000-0000-4000-a000-0000000000a3', 'seed_a1_2', now() - interval '45 minutes'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-f000-0000000000a1',
   'in', 'text', 'Pode ser às 15h?', 'received', 'contact', null, 'seed_a1_3', now() - interval '40 minutes'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a2', '00000000-0000-4000-f000-0000000000a1',
   'in', 'text', 'Preciso remarcar meu retorno.', 'received', 'contact', null, 'seed_a2_1', now() - interval '3 hours'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a3', '00000000-0000-4000-f000-0000000000a1',
   'in', 'text', 'Vocês atendem convênio Amil?', 'received', 'contact', null, 'seed_a3_1', now() - interval '10 minutes'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-f000-0000000000b1',
   'in', 'text', 'O apartamento da Barra ainda está disponível?', 'received', 'contact', null, 'seed_b1_1', now() - interval '2 hours'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-f000-0000000000b1',
   'out', 'text', 'Está sim, Rafael. Quer visitar no sábado?', 'delivered', 'user',
   '00000000-0000-4000-a000-0000000000b3', 'seed_b1_2', now() - interval '110 minutes');

-- Conversas já lidas pela equipe (só a da fila fica com não lidas).
update public.conversations set unread_count = 0
 where id in ('00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-f100-0000000000a2',
              '00000000-0000-4000-f100-0000000000b1');

insert into public.event_log (organization_id, source, channel_session_id, external_id, type, payload, processed_at) values
  ('00000000-0000-4000-b000-00000000000a', 'waha', '00000000-0000-4000-f000-0000000000a1', 'seed:session.status:1',
   'session.status', '{"payload":{"status":"STOPPED"}}', now()),
  ('00000000-0000-4000-b000-00000000000b', 'waha', '00000000-0000-4000-f000-0000000000b1', 'seed:session.status:1',
   'session.status', '{"payload":{"status":"STOPPED"}}', now());

-- =============================================================================
-- Fase 3b · Operação do atendimento. IDs f2… = setores, f3… = respostas rápidas.
-- Todos começam "offline": o rodízio só distribui quando alguém fica disponível.
-- =============================================================================

insert into public.sectors (id, organization_id, name, round_robin) values
  ('00000000-0000-4000-f200-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Comercial', true),
  ('00000000-0000-4000-f200-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'Pós-venda', false),
  ('00000000-0000-4000-f200-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Vendas', true);

insert into public.sector_members (organization_id, sector_id, user_id, is_supervisor) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f200-0000000000a1', '00000000-0000-4000-a000-0000000000a3', false),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f200-0000000000a1', '00000000-0000-4000-a000-0000000000a2', true),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f200-0000000000a2', '00000000-0000-4000-a000-0000000000a2', false),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f200-0000000000b1', '00000000-0000-4000-a000-0000000000b3', false);

insert into public.attendant_availability (organization_id, user_id, status, capacity) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a3', 'offline', 5),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2', 'offline', 10),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b3', 'offline', 5);

-- Conversa nova nos números do seed entra no setor de vendas de cada tenant.
update public.channel_sessions set default_sector_id = '00000000-0000-4000-f200-0000000000a1'
 where id = '00000000-0000-4000-f000-0000000000a1';
update public.channel_sessions set default_sector_id = '00000000-0000-4000-f200-0000000000b1'
 where id = '00000000-0000-4000-f000-0000000000b1';

insert into public.conversation_notes (organization_id, conversation_id, author_id, body) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-a000-0000000000a3',
   'Paciente prefere horários à tarde. Confirmar convênio antes da avaliação.'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-a000-0000000000b3',
   'Cliente quer financiar pela Caixa.');

insert into public.conversation_drafts (organization_id, conversation_id, user_id, body) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a1', '00000000-0000-4000-a000-0000000000a3',
   'Marina, consegui um horário'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-a000-0000000000b3',
   'Rafael, sábado às 10h');

insert into public.quick_replies (id, organization_id, shortcut, title, body, sector_id) values
  ('00000000-0000-4000-f300-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'ola', 'Boas-vindas',
   'Olá, {{contato.primeiro_nome}}! Aqui é {{atendente.primeiro_nome}}, da {{organizacao.nome}}. Como posso ajudar?', null),
  ('00000000-0000-4000-f300-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'endereco', 'Endereço',
   'Estamos na Rua das Flores, 123 — Centro. Atendemos de segunda a sábado, das 8h às 18h.', null),
  ('00000000-0000-4000-f300-0000000000a3', '00000000-0000-4000-b000-00000000000a', 'avaliacao', 'Agendar avaliação',
   'A avaliação é gratuita e leva cerca de 30 minutos. Qual dia fica melhor para você?',
   '00000000-0000-4000-f200-0000000000a1'),
  ('00000000-0000-4000-f300-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'visita', 'Agendar visita',
   'Oi, {{contato.primeiro_nome}}! Posso agendar uma visita ao imóvel. Qual horário fica bom?', null);

-- Opt-outs de exemplo (hash de mentira: não corresponde a nenhum telefone do seed).
insert into public.opt_outs (organization_id, address_hash, source, reason) values
  ('00000000-0000-4000-b000-00000000000a', repeat('a', 64), 'manual', 'Exemplo do seed'),
  ('00000000-0000-4000-b000-00000000000b', repeat('b', 64), 'manual', 'Exemplo do seed');

-- =============================================================================
-- Fase 4a · Agente de IA. IDs f4… = credenciais, f5… = agentes, f6… = versões,
-- f7… = execuções. A credencial do seed é do provedor falso (só funciona fora de
-- produção, ADR 0016): o agente responde sem chave real. Nenhum número começa com
-- agente padrão; ligue em Canais → Conexões.
-- =============================================================================

insert into public.ai_provider_credentials (id, organization_id, provider, name, api_key_enc, key_last4, created_by) values
  ('00000000-0000-4000-f400-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'fake', 'Provedor de teste (falso)',
   'v1.seed.seed.seed', 'test', '00000000-0000-4000-a000-0000000000a1'),
  ('00000000-0000-4000-f400-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'fake', 'Provedor de teste (falso)',
   'v1.seed.seed.seed', 'test', '00000000-0000-4000-a000-0000000000b1');
update public.ai_provider_credentials set status = 'valid', checked_at = now()
 where id in ('00000000-0000-4000-f400-0000000000a1', '00000000-0000-4000-f400-0000000000b1');
delete from public.jobs where type = 'ai.credential_check';

insert into public.ai_purpose_bindings (organization_id, purpose, credential_id, model) values
  ('00000000-0000-4000-b000-00000000000a', 'conversa', '00000000-0000-4000-f400-0000000000a1', null),
  ('00000000-0000-4000-b000-00000000000b', 'conversa', '00000000-0000-4000-f400-0000000000b1', null);

insert into public.ai_agents (id, organization_id, name, description, handoff_sector_id, created_by) values
  ('00000000-0000-4000-f500-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Assistente da clínica',
   'Tira dúvidas, agenda avaliações e passa para a recepção quando precisa.',
   '00000000-0000-4000-f200-0000000000a1', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f500-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Assistente de vendas',
   'Qualifica interessados em imóveis e agenda visitas.',
   '00000000-0000-4000-f200-0000000000b1', '00000000-0000-4000-a000-0000000000b2'),
  -- Fase 11a · colegas: o primeiro agente de cada empresa pode passar a conversa para eles.
  ('00000000-0000-4000-f500-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'Financeiro da clínica',
   'Segunda via de boleto, parcelamento, reembolso e pagamentos.',
   '00000000-0000-4000-f200-0000000000a1', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f500-0000000000b2', '00000000-0000-4000-b000-00000000000b', 'Locação',
   'Aluguel: documentos, fiador, contrato e vistoria.',
   '00000000-0000-4000-f200-0000000000b1', '00000000-0000-4000-a000-0000000000b2');

-- Fase 4b · Base de conhecimento. IDs f8… = fontes. Uma FAQ por tenant, já indexada
-- (trechos sem embedding: a busca usa só o texto, como numa empresa sem chave OpenAI).
insert into public.ai_knowledge_sources (id, organization_id, kind, title, created_by) values
  ('00000000-0000-4000-f800-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'faq', 'Perguntas frequentes da clínica',
   '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f800-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'faq', 'Perguntas frequentes da imobiliária',
   '00000000-0000-4000-a000-0000000000b2');

insert into public.ai_faq_items (organization_id, source_id, question, answer, position) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f800-0000000000a1', 'Vocês aceitam convênio?',
   'Aceitamos os convênios OdontoPrev, Amil Dental e SulAmérica Odonto. Traga a carteirinha na avaliação.', 0),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f800-0000000000a1', 'Tem estacionamento?',
   'Sim, temos estacionamento conveniado no Edifício Central, ao lado da clínica, com 1 hora grátis.', 1),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f800-0000000000a1', 'Dá para parcelar o tratamento?',
   'Sim, em até 12 vezes sem juros no cartão de crédito.', 2),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f800-0000000000b1', 'Quais documentos preciso para alugar?',
   'RG, CPF, comprovante de renda dos últimos 3 meses e comprovante de residência.', 0),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f800-0000000000b1', 'A visita ao imóvel é cobrada?',
   'Não, a visita é gratuita e acompanhada por um corretor.', 1);

insert into public.ai_chunks (organization_id, source_id, ord, content, tokens)
select organization_id, source_id, position,
       'Pergunta: ' || question || E'
Resposta: ' || answer,
       (char_length(question) + char_length(answer)) / 4
  from public.ai_faq_items;

update public.ai_knowledge_sources s
   set status = 'pronta', indexed_at = now(), content_hash = 'seed',
       chunk_count = (select count(*) from public.ai_chunks c where c.source_id = s.id);
delete from public.jobs where type = 'knowledge.index';

insert into public.ai_agent_versions (id, organization_id, agent_id, system_prompt, model, knowledge_source_ids, created_by) values
  ('00000000-0000-4000-f600-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f500-0000000000a1',
   E'Você é a assistente virtual da Clínica Sorriso, uma clínica odontológica.\n'
   '- Atendemos de segunda a sábado, das 8h às 18h, na Rua das Flores, 123 — Centro.\n'
   '- A avaliação é gratuita e leva cerca de 30 minutos.\n'
   '- Não informe preços de tratamento: eles dependem da avaliação.\n'
   '- Quando a pessoa quiser agendar, pergunte o melhor dia e horário e registre o lead na etapa "Qualificação".',
   'claude-sonnet-5-5', '{00000000-0000-4000-f800-0000000000a1}', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f600-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f500-0000000000b1',
   E'Você é o assistente de vendas da Imobiliária Horizonte.\n'
   '- Pergunte o bairro, o número de quartos e a faixa de preço que a pessoa procura.\n'
   '- Ofereça agendar uma visita e registre o lead.',
   'claude-sonnet-5-5', '{00000000-0000-4000-f800-0000000000b1}', '00000000-0000-4000-a000-0000000000b2');

-- Fase 11a · os colegas e a equipe do primeiro agente (antes de publicar: a versão publicada não muda).
insert into public.ai_agent_versions (id, organization_id, agent_id, system_prompt, model, created_by) values
  ('00000000-0000-4000-f600-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f500-0000000000a2',
   E'Você é a Bia, do financeiro da Clínica Sorriso.\n'
   '- Ajude com segunda via de boleto, parcelamento (até 12 vezes sem juros no cartão) e reembolso.\n'
   '- Para segunda via e reembolso, registre uma tarefa para a equipe do financeiro.',
   'claude-sonnet-5-5', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f600-0000000000b2', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f500-0000000000b2',
   E'Você é o Caio, da equipe de locação da Imobiliária Horizonte.\n'
   '- Explique os documentos para alugar, as garantias (fiador, seguro-fiança ou caução) e como é a vistoria.',
   'claude-sonnet-5-5', '00000000-0000-4000-a000-0000000000b2');
update public.ai_agent_versions set transfer_agent_ids = '{00000000-0000-4000-f500-0000000000a2}'
 where id = '00000000-0000-4000-f600-0000000000a1';
update public.ai_agent_versions set transfer_agent_ids = '{00000000-0000-4000-f500-0000000000b2}'
 where id = '00000000-0000-4000-f600-0000000000b1';

update public.ai_agents set published_version_id = '00000000-0000-4000-f600-0000000000a1'
 where id = '00000000-0000-4000-f500-0000000000a1';
update public.ai_agents set published_version_id = '00000000-0000-4000-f600-0000000000b1'
 where id = '00000000-0000-4000-f500-0000000000b1';
update public.ai_agents set published_version_id = '00000000-0000-4000-f600-0000000000a2'
 where id = '00000000-0000-4000-f500-0000000000a2';
update public.ai_agents set published_version_id = '00000000-0000-4000-f600-0000000000b2'
 where id = '00000000-0000-4000-f500-0000000000b2';

insert into public.ai_budgets (organization_id, monthly_limit_cents) values
  ('00000000-0000-4000-b000-00000000000a', 5000),
  ('00000000-0000-4000-b000-00000000000b', 5000);

-- Uma execução de teste por tenant (aba "Testar"), com chamada, passos e guardrail.
insert into public.ai_agent_runs (id, organization_id, agent_id, version_id, is_test, status, reason, cost_usd_micros,
                                  latency_ms, finished_at) values
  ('00000000-0000-4000-f700-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f500-0000000000a1',
   '00000000-0000-4000-f600-0000000000a1', true, 'replied', null, 2500, 900, now()),
  ('00000000-0000-4000-f700-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f500-0000000000b1',
   '00000000-0000-4000-f600-0000000000b1', true, 'replied', null, 2500, 900, now());

insert into public.agent_turn_traces (organization_id, run_id, steps) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f700-0000000000a1',
   '[{"kind":"reply","text":"Olá! Como posso ajudar?"}]'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f700-0000000000b1',
   '[{"kind":"reply","text":"Olá! Que imóvel você procura?"}]');

insert into public.llm_calls (organization_id, run_id, provider, model, purpose, input_tokens, output_tokens,
                              cost_usd_micros, stop_reason, latency_ms) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f700-0000000000a1', 'fake', 'fake', 'conversa',
   1000, 50, 2500, 'end_turn', 900),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f700-0000000000b1', 'fake', 'fake', 'conversa',
   1000, 50, 2500, 'end_turn', 900);

insert into public.before_send_traces (organization_id, run_id, guardrail, passed) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f700-0000000000a1', 'tamanho', true),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f700-0000000000b1', 'tamanho', true);

insert into public.knowledge_searches (organization_id, run_id, query, results) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f700-0000000000a1', 'aceita convênio?', '[]'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f700-0000000000b1', 'documentos para alugar', '[]');

-- Já vistos/resolvidos: não aparecem como faixa nem como caso aberto.
insert into public.ai_alerts (organization_id, kind, message, acknowledged_by, acknowledged_at) values
  ('00000000-0000-4000-b000-00000000000a', 'provider_error', 'Exemplo do seed.', '00000000-0000-4000-a000-0000000000a2', now()),
  ('00000000-0000-4000-b000-00000000000b', 'provider_error', 'Exemplo do seed.', '00000000-0000-4000-a000-0000000000b2', now());

insert into public.agent_cases (organization_id, conversation_id, agent_id, reason, summary, status, resolved_by, resolved_at) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a3', '00000000-0000-4000-f500-0000000000a1',
   'Exemplo do seed', 'Perguntou sobre convênio.', 'resolved', '00000000-0000-4000-a000-0000000000a2', now()),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-f500-0000000000b1',
   'Exemplo do seed', 'Quer visitar no sábado.', 'resolved', '00000000-0000-4000-a000-0000000000b2', now());

-- Fase 11a · uma passagem antiga entre agentes por tenant (só o registro: a conversa não muda).
insert into public.agent_transfers (organization_id, conversation_id, from_agent_id, to_agent_id, reason, summary, created_at) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f100-0000000000a3', '00000000-0000-4000-f500-0000000000a1',
   '00000000-0000-4000-f500-0000000000a2', 'Exemplo do seed', 'Quis saber do parcelamento.', now() - interval '2 days'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f100-0000000000b1', '00000000-0000-4000-f500-0000000000b1',
   '00000000-0000-4000-f500-0000000000b2', 'Exemplo do seed', 'Quer alugar, não comprar.', now() - interval '2 days');

-- Fase 11b · Triagem por número (ADR 0038). IDs e100… = triagens, e200… = membros,
-- e300… = decisões. Nenhum número do seed usa triagem (os agentes padrão continuam).
insert into public.ai_routers (id, organization_id, name, instructions, fallback_agent_id, created_by) values
  ('00000000-0000-4000-e100-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Triagem da recepção',
   'Quem fala de boleto ou pagamento é o financeiro.', '00000000-0000-4000-f500-0000000000a1', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-e100-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Triagem da imobiliária',
   '', '00000000-0000-4000-f500-0000000000b1', '00000000-0000-4000-a000-0000000000b2');
insert into public.ai_router_members (id, organization_id, router_id, agent_id) values
  ('00000000-0000-4000-e200-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-e100-0000000000a1', '00000000-0000-4000-f500-0000000000a1'),
  ('00000000-0000-4000-e200-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-e100-0000000000a1', '00000000-0000-4000-f500-0000000000a2'),
  ('00000000-0000-4000-e200-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-e100-0000000000b1', '00000000-0000-4000-f500-0000000000b1'),
  ('00000000-0000-4000-e200-0000000000b2', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-e100-0000000000b1', '00000000-0000-4000-f500-0000000000b2');
insert into public.ai_router_decisions (id, organization_id, router_id, conversation_id, outcome, chosen_agent_id, fallback,
                                        reason, confidence, attempt, created_at) values
  ('00000000-0000-4000-e300-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-e100-0000000000a1',
   '00000000-0000-4000-f100-0000000000a3', 'escolheu', '00000000-0000-4000-f500-0000000000a2', false,
   'Exemplo do seed: perguntou do parcelamento.', 'alta', 1, now() - interval '2 days'),
  ('00000000-0000-4000-e300-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-e100-0000000000b1',
   '00000000-0000-4000-f100-0000000000b1', 'nao_sabe', null, true, 'Exemplo do seed: só disse oi.', 'baixa', 1,
   now() - interval '2 days');

-- Fase 5 · Captação e automações. IDs f9… = fontes, fa… = regras, fb… = recebimentos,
-- fc… = execuções. Tokens do seed (só dev): cap_seed_sorriso / cap_seed_horizonte.
insert into public.webhook_sources (id, organization_id, name, kind, token_hash, token_last4, template, pipeline_id,
                                    stage_id, tags, consent_text, created_by)
select v.id::uuid, v.org::uuid, v.name, v.kind, encode(extensions.digest(v.token, 'sha256'), 'hex'), right(v.token, 4),
       v.template, s.pipeline_id, s.id, v.tags::text[], v.consent, v.creator::uuid
  from (values
    ('00000000-0000-4000-f900-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Formulário do site', 'formulario',
     'cap_seed_sorriso', 'formulario_vendzen', '{site}', 'Aceito receber contato da Clínica Sorriso pelo WhatsApp.',
     '00000000-0000-4000-a000-0000000000a2'),
    ('00000000-0000-4000-f900-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Portais (Zapier)', 'webhook',
     'cap_seed_horizonte', 'generico', '{portal}', '', '00000000-0000-4000-a000-0000000000b2')
  ) as v(id, org, name, kind, token, template, tags, consent, creator)
  join public.pipelines p on p.organization_id = v.org::uuid and p.is_default
  join public.stages s on s.pipeline_id = p.id and s.name = 'Novo';

insert into public.webhook_lead_captures (id, organization_id, source_id, event_id, status, contact_id, lead_id, fields,
                                          processed_at) values
  ('00000000-0000-4000-fb00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-f900-0000000000a1',
   '00000000-0000-4000-fb10-0000000000a1', 'processado', '00000000-0000-4000-c000-0000000000a3',
   '00000000-0000-4000-d000-0000000000a3', '{"name":"Luiza Andrade","utm_source":"google"}', now()),
  ('00000000-0000-4000-fb00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-f900-0000000000b1',
   '00000000-0000-4000-fb10-0000000000b1', 'processado', '00000000-0000-4000-c000-0000000000b2',
   '00000000-0000-4000-d000-0000000000b2', '{"name":"Fernanda Souza","utm_source":"zap"}', now());

-- Regras do seed nascem pausadas (nada dispara sem revisão).
insert into public.automation_rules (id, organization_id, name, description, trigger, trigger_params, actions, created_by) values
  ('00000000-0000-4000-fa00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Boas-vindas ao lead do site',
   'Lead do formulário do site recebe a tag e a mensagem de boas-vindas.', 'capture.received',
   '{"source_id":"00000000-0000-4000-f900-0000000000a1"}',
   '[{"type":"tag_add","target":"contact","tag":"boas-vindas"},{"type":"whatsapp_send","text":"Olá, {{contato.primeiro_nome}}! Recebemos seu contato pelo site da {{empresa.nome}}. Já já falamos com você."}]',
   '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fa00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Lead parado 3 dias',
   'Cria uma tarefa para o responsável quando o lead fica 3 dias na mesma etapa.', 'lead.idle', '{"hours":72}',
   '[{"type":"task_create","title":"Retomar contato com {{contato.nome}}","due_in_hours":4,"assignee":"lead_owner"}]',
   '00000000-0000-4000-a000-0000000000b2');

insert into public.domain_events (id, organization_id, kind, contact_id, lead_id, capture_id, actor_kind) values
  ('00000000-0000-4000-fd00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'capture.received',
   '00000000-0000-4000-c000-0000000000a3', '00000000-0000-4000-d000-0000000000a3', '00000000-0000-4000-fb00-0000000000a1', 'system'),
  ('00000000-0000-4000-fd00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'lead.idle',
   '00000000-0000-4000-c000-0000000000b2', '00000000-0000-4000-d000-0000000000b2', null, 'system');

insert into public.automation_runs (id, organization_id, rule_id, event_id, trigger, contact_id, lead_id, status, next_step,
                                    test, finished_at) values
  ('00000000-0000-4000-fc00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-fa00-0000000000a1',
   '00000000-0000-4000-fd00-0000000000a1', 'capture.received', '00000000-0000-4000-c000-0000000000a3',
   '00000000-0000-4000-d000-0000000000a3', 'ok', 1, true, now()),
  ('00000000-0000-4000-fc00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-fa00-0000000000b1',
   '00000000-0000-4000-fd00-0000000000b1', 'lead.idle', '00000000-0000-4000-c000-0000000000b2',
   '00000000-0000-4000-d000-0000000000b2', 'ok', 1, true, now());

insert into public.automation_run_steps (organization_id, run_id, position, action, status, result) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-fc00-0000000000a1', 0, 'tag_add', 'ok', '{"tag":"boas-vindas"}'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-fc00-0000000000b1', 0, 'task_create', 'ok', '{"title":"Retomar contato"}');

-- Fase 5c · LGPD. IDs fe… = solicitações do titular (uma em aberto por tenant, só exportação:
-- apagar um contato do seed mudaria os outros testes).
insert into public.lgpd_requests (id, organization_id, contact_id, kind, channel, description, requested_by) values
  ('00000000-0000-4000-fe00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a4',
   'exportar', 'email', 'Pediu por e-mail uma cópia dos dados.', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fe00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-c000-0000000000b3',
   'exportar', 'whatsapp', 'Pediu pelo WhatsApp uma cópia dos dados.', '00000000-0000-4000-a000-0000000000b2');

-- Fase 8a · Agenda. IDs 8a… = tipos de reunião, 8b… = reuniões. Conexões Google de exemplo
-- ficam com erro (o token não é real). As reuniões do seed já passaram: não criam job.
insert into public.availability_schedules (organization_id, user_id) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2');

insert into public.calendar_connections (organization_id, user_id, account_email, refresh_token_enc, status, last_error) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2', 'gerente@sorriso.test', 'seed-sem-token', 'erro', 'Conexão de exemplo do seed: conecte de novo.'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2', 'gerente@horizonte.test', 'seed-sem-token', 'erro', 'Conexão de exemplo do seed: conecte de novo.');

insert into public.booking_event_types (id, organization_id, owner_user_id, slug, name, description, duration_minutes,
                                        location_kind, min_notice_minutes, created_by) values
  ('00000000-0000-4000-8a00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2',
   'avaliacao', 'Avaliação', 'Primeira conversa para entender o que você precisa.', 30, 'google_meet', 240,
   '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-8a00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2',
   'conversa', 'Conversa inicial', 'Vamos entender o imóvel que você procura.', 40, 'google_meet', 60,
   '00000000-0000-4000-a000-0000000000b2');

insert into public.bookings (id, organization_id, event_type_id, contact_id, starts_at, ends_at, status, invitee_name,
                             invitee_email, invitee_phone, answers, title, source) values
  ('00000000-0000-4000-8b00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-8a00-0000000000a1',
   '00000000-0000-4000-c000-0000000000a1', now() - interval '10 days', now() - interval '10 days' + interval '30 minutes',
   'realizada', 'Marina Costa', 'marina@exemplo.test', '+5511987650001', '{"assunto":"Marina quer saber do implante"}',
   'Avaliação', 'pagina'),
  ('00000000-0000-4000-8b00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-8a00-0000000000b1',
   '00000000-0000-4000-c000-0000000000b1', now() - interval '8 days', now() - interval '8 days' + interval '40 minutes',
   'realizada', 'Rafael Lima', 'rafael@exemplo.test', '+5521998760001', '{}', 'Conversa inicial', 'equipe');

-- Fase 10a · Avisos. IDs a10… = avisos (um lido e um não lido por tenant); preferências do gerente.
insert into public.notifications (id, organization_id, user_id, kind, title, body, link_kind, link_id, contact_id,
                                  actor_kind, read_at) values
  ('00000000-0000-4000-a100-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a3',
   'conversa', 'Conversa com Marina atribuída a você', 'Rodízio', 'conversation', '00000000-0000-4000-f100-0000000000a1',
   '00000000-0000-4000-c000-0000000000a1', 'system', null),
  ('00000000-0000-4000-a100-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2',
   'alerta_ia', 'Orçamento de IA perto do limite', 'Exemplo do seed.', null, null, null, 'system', now()),
  ('00000000-0000-4000-a100-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b3',
   'conversa', 'Conversa com Rafael atribuída a você', 'Rodízio', 'conversation', '00000000-0000-4000-f100-0000000000b1',
   '00000000-0000-4000-c000-0000000000b1', 'system', null),
  ('00000000-0000-4000-a100-0000000000b2', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2',
   'alerta_ia', 'Orçamento de IA perto do limite', 'Exemplo do seed.', null, null, null, 'system', now());

insert into public.notification_preferences (organization_id, user_id, muted_kinds, sound, browser) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-0000000000a2', '{tarefa}', true, false),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-0000000000b2', '{tarefa}', true, false);

-- Fase 10b · Follow-up. IDs ff00… = fluxos, ff10… = inscrições, ff20… = recibos de passo.
-- A: fluxo de silêncio pausado; B: fluxo manual ativo (revisado pelo gerente).
insert into public.followup_flows (id, organization_id, name, description, status, entry_kind, entry_params, steps,
                                   smart_time, end_action, reviewed_by, created_by) values
  ('00000000-0000-4000-ff00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Retomar orçamento',
   'Paciente recebeu o orçamento e parou de responder.', 'pausado', 'silencio', '{"hours": 48}',
   '[{"mode": "texto", "wait_hours": 0, "text": "Oi {{contato.primeiro_nome}}, conseguiu ver o orçamento? Fico à disposição para tirar dúvidas."},
     {"mode": "texto", "wait_hours": 72, "text": "{{contato.primeiro_nome}}, ainda quer agendar a avaliação? É só me responder por aqui."}]',
   false, '{"type": "nada"}', null, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-ff00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Proposta enviada',
   'Iniciado pela conversa depois de mandar a proposta do imóvel.', 'ativo', 'manual', '{}',
   '[{"mode": "texto", "wait_hours": 24, "text": "Oi {{contato.primeiro_nome}}, ficou alguma dúvida sobre a proposta?"},
     {"mode": "ia", "wait_hours": 72, "agent_id": "00000000-0000-4000-f500-0000000000b1", "instruction": "Retome com leveza e pergunte se ainda faz sentido conversar sobre o imóvel."}]',
   true, '{"type": "nada"}', '00000000-0000-4000-a000-0000000000b2', '00000000-0000-4000-a000-0000000000b2');

insert into public.followup_enrollments (id, organization_id, flow_id, contact_id, conversation_id, status, current_step,
                                         stop_reason, enrolled_by_kind, started_at, last_sent_at) values
  ('00000000-0000-4000-ff10-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-ff00-0000000000a1',
   '00000000-0000-4000-c000-0000000000a1', '00000000-0000-4000-f100-0000000000a1', 'concluido', 2, null, 'system',
   now() - interval '10 days', now() - interval '7 days'),
  ('00000000-0000-4000-ff10-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-ff00-0000000000b1',
   '00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-f100-0000000000b1', 'parado', 1, 'Parado pela equipe.', 'user',
   now() - interval '5 days', now() - interval '4 days');

insert into public.followup_steps_sent (id, organization_id, enrollment_id, step, status) values
  ('00000000-0000-4000-ff20-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-ff10-0000000000a1', 0, 'enviado'),
  ('00000000-0000-4000-ff20-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-ff10-0000000000a1', 1, 'enviado'),
  ('00000000-0000-4000-ff20-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-ff10-0000000000b1', 0, 'enviado');

-- =============================================================================
-- Fase 12a · Hub de modelos (ADR 0043). IDs fa00… = instalações de pacote (registro só:
-- os agentes do seed são os da Fase 4a; instale um pacote pela tela para ver o hub cheio).
-- =============================================================================
insert into public.agent_package_installs (id, organization_id, package_key, package_version, answers, result, installed_by) values
  ('00000000-0000-4000-fa00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'estetica', 1,
   '{"nome": "Clínica Sorriso", "persona": "Bia", "cidade": "Campinas, Cambuí"}', '{}', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fa00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'emagrecimento', 1,
   '{"nome": "Imobiliária Horizonte", "persona": "Léo", "cidade": "Curitiba, Batel"}', '{}', '00000000-0000-4000-a000-0000000000b2');

-- =============================================================================
-- Fase 12e · Campanhas (ADR 0043). IDs fb00… O contato 1 de cada empresa veio da campanha
-- (o trigger só preenche no primeiro toque; aqui o seed grava direto).
-- =============================================================================
insert into public.ad_campaigns (id, organization_id, name, code, channel, utm_campaign, spend_cents, starts_on, status, created_by) values
  ('00000000-0000-4000-fb00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Clareamento dezembro', 'clareamento', 'meta', 'clareamento-dez', 150000, '2026-12-01', 'ativa', '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fb00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Avaliação gratuita', 'avaliacao', 'google', null, 80000, '2026-12-01', 'ativa', '00000000-0000-4000-a000-0000000000b2');

-- =============================================================================
-- Fase 13 · Memória do contato (ADR 0044). IDs fc00… Uma lembrança da equipe e uma do agente.
-- =============================================================================
insert into public.contact_memories (id, organization_id, contact_id, fact, source, agent_id, created_by) values
  ('00000000-0000-4000-fc00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a1', 'Prefere atendimento de manhã, antes das 10h.', 'user', null, '00000000-0000-4000-a000-0000000000a3'),
  ('00000000-0000-4000-fc00-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a1', 'Tem medo de agulha: explicar a anestesia com calma.', 'ai_agent', '00000000-0000-4000-f500-0000000000a1', null),
  ('00000000-0000-4000-fc00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-c000-0000000000b1', 'Procura apartamento de 3 quartos perto do metrô.', 'user', null, '00000000-0000-4000-a000-0000000000b3');

-- =============================================================================
-- Fase 14 · Catálogo e propostas (ADR 0045). IDs fd00… (itens), fe00… (propostas), ff00… (linhas).
-- A proposta nasce em rascunho; a da empresa A já foi enviada (o update passa pela máquina de status).
-- =============================================================================
insert into public.catalog_items (id, organization_id, name, description, kind, unit, sku, price_cents, created_by) values
  ('00000000-0000-4000-fd00-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Clareamento a laser', 'Duas sessões de 40 minutos.', 'servico', 'sessão', 'CLR-01', 120000, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fd00-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'Implante unitário', 'Pino de titânio e coroa de porcelana.', 'servico', 'un', 'IMP-01', 450000, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fd00-0000000000a3', '00000000-0000-4000-b000-00000000000a', 'Kit de escovação', 'Escova macia, fio e creme dental.', 'produto', 'kit', null, 8900, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-fd00-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Avaliação de imóvel', 'Laudo de avaliação para venda.', 'servico', 'un', 'AVL-01', 90000, '00000000-0000-4000-a000-0000000000b2');

insert into public.proposals (id, organization_id, contact_id, lead_id, title, valid_until, notes, discount_cents, created_by) values
  ('00000000-0000-4000-fe00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-c000-0000000000a1', '00000000-0000-4000-d000-0000000000a1', 'Implante e clareamento', current_date + 15, 'Parcelamos em até 10x no cartão.', 20000, '00000000-0000-4000-a000-0000000000a3'),
  ('00000000-0000-4000-fe00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-d000-0000000000b1', 'Avaliação do apartamento', current_date + 10, '', 0, '00000000-0000-4000-a000-0000000000b3');

insert into public.proposal_items (id, organization_id, proposal_id, catalog_item_id, description, quantity, unit_price_cents, position) values
  ('00000000-0000-4000-ff00-0000000000a1', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-fe00-0000000000a1', '00000000-0000-4000-fd00-0000000000a2', 'Implante unitário', 1, 450000, 0),
  ('00000000-0000-4000-ff00-0000000000a2', '00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-fe00-0000000000a1', '00000000-0000-4000-fd00-0000000000a1', 'Clareamento a laser', 2, 120000, 1),
  ('00000000-0000-4000-ff00-0000000000b1', '00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-fe00-0000000000b1', '00000000-0000-4000-fd00-0000000000b1', 'Avaliação de imóvel', 1, 90000, 0);

update public.proposals set status = 'enviada' where id = '00000000-0000-4000-fe00-0000000000a1';

-- =============================================================================
-- Fase 15 · Metas do mês corrente (ADR 0046). IDs f900… Uma da equipe e uma da pessoa em cada empresa.
-- =============================================================================
insert into public.team_goals (id, organization_id, period, metric, user_id, target, created_by) values
  ('00000000-0000-4000-f900-0000000000a1', '00000000-0000-4000-b000-00000000000a', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'vendas_valor', null, 5000000, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f900-0000000000a2', '00000000-0000-4000-b000-00000000000a', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'atendimentos', '00000000-0000-4000-a000-0000000000a3', 40, '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-f900-0000000000b1', '00000000-0000-4000-b000-00000000000b', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'vendas_qtd', null, 4, '00000000-0000-4000-a000-0000000000b2'),
  ('00000000-0000-4000-f900-0000000000b2', '00000000-0000-4000-b000-00000000000b', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'reunioes', '00000000-0000-4000-a000-0000000000b3', 10, '00000000-0000-4000-a000-0000000000b2');

-- =============================================================================
-- Fase 16 · Habilidades (ADR 0047). IDs e400…, nenhuma ligada a agente (o teste liga). O histórico
-- de publicações nasce pelo trigger nos updates de `published_version_id` acima.
-- =============================================================================
insert into public.ai_skills (id, organization_id, name, description, instructions, created_by) values
  ('00000000-0000-4000-e400-0000000000a1', '00000000-0000-4000-b000-00000000000a', 'Falar de preço',
   'Como responder quando o cliente pergunta valor.',
   E'- Diga o preço do catálogo quando houver; se não houver, diga que a avaliação define o valor.\n'
   '- Sempre ofereça o parcelamento (até 12 vezes sem juros no cartão).\n'
   '- Nunca dê desconto: quem decide desconto é a equipe.',
   '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-e400-0000000000a2', '00000000-0000-4000-b000-00000000000a', 'Objeção: medo de dor',
   'Quando o paciente diz que tem medo do procedimento.',
   E'- Acolha o medo sem minimizar.\n- Explique que a anestesia é local e que a equipe para quando o paciente pedir.',
   '00000000-0000-4000-a000-0000000000a2'),
  ('00000000-0000-4000-e400-0000000000b1', '00000000-0000-4000-b000-00000000000b', 'Primeiro contato',
   'Como abrir a conversa com quem chegou pelo anúncio.',
   E'- Pergunte se a pessoa quer comprar ou alugar e em qual bairro.\n- Só depois fale de valores.',
   '00000000-0000-4000-a000-0000000000b2');

-- =============================================================================
-- Fim: avisos criados pelos triggers durante o próprio seed (atribuições, reuniões...).
-- Num banco novo as migrations rodam antes do seed; só os avisos fixos acima ficam.
-- =============================================================================
delete from public.notifications where id::text not like '00000000-%';
