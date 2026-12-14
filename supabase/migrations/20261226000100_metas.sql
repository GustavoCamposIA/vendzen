-- =============================================================================
-- Fase 15 · Metas da equipe e desempenho (ADR 0046)
--   * team_goals: meta do mês ("AAAA-MM") por métrica, da equipe toda (user_id null) ou de uma
--     pessoa. Gerente cria e muda; cada um vê as da equipe e as próprias; gerente vê todas.
--   * Os números de desempenho são somas das tabelas que já existem (leads, propostas, reuniões,
--     mensagens, tarefas): nada novo para gravar.
-- Compatível com o código anterior: só uma tabela nova.
-- =============================================================================

create table public.team_goals (
  id uuid primary key default app.uuid_v7(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  metric text not null check (metric in ('vendas_valor', 'vendas_qtd', 'propostas_valor', 'reunioes', 'atendimentos', 'tarefas')),
  user_id uuid references auth.users (id) on delete cascade,
  target bigint not null check (target between 1 and 100000000000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index team_goals_unique on public.team_goals
  (organization_id, period, metric, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index team_goals_period on public.team_goals (organization_id, period);

-- Meta de pessoa só para membro ativo que atende (leitor não tem meta).
create trigger goal_user_is_member before insert or update of user_id on public.team_goals
  for each row execute function app.assert_owner_is_member('user_id');
create trigger touch_updated_at before update on public.team_goals
  for each row execute function app.touch_updated_at();
create trigger audit_row after insert or update or delete on public.team_goals
  for each row execute function app.audit_row();

alter table public.team_goals enable row level security;
grant all on public.team_goals to service_role;
grant select, delete on public.team_goals to authenticated;
grant insert (organization_id, period, metric, user_id, target) on public.team_goals to authenticated;
grant update (target) on public.team_goals to authenticated;

create policy team_goals_select on public.team_goals for select to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[])
         and (user_id is null or user_id = (select auth.uid()) or app.has_role(organization_id, 'manager')));
create policy team_goals_insert on public.team_goals for insert to authenticated
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy team_goals_update on public.team_goals for update to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'))
  with check (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
create policy team_goals_delete on public.team_goals for delete to authenticated
  using (organization_id = any ((select app.user_org_ids())::uuid[]) and app.has_role(organization_id, 'manager'));
