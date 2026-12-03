-- Fase 5c (achado no smoke test de produção): a Fase 3b pôs o "Setor de entrada" no formulário
-- de nova conexão (createChannel grava default_sector_id), mas o grant de INSERT da coluna não veio
-- junto. Resultado: "Conectar número" falhava com 42501 numa organização nova. A FK composta
-- (organization_id, default_sector_id) já garante que o setor é do mesmo tenant.
grant insert (default_sector_id) on public.channel_sessions to authenticated;
