# ADR 0002 — SQL puro, Kysely e contexto de tenant no banco

- Status: aceito (2026-12-02)

## Contexto
O isolamento entre tenants é o requisito mais crítico. RLS, funções e triggers são o centro do modelo, e ORMs que geram migrations escondem isso.

## Decisão
1. Migrations em **SQL puro** (`supabase/migrations`), aplicadas pela Supabase CLI.
2. Consultas no servidor com **Kysely** (tipado). `supabase-js` só para Auth, Realtime e Storage.
3. Toda consulta passa por um de dois helpers de `@leadify/db`:
   - `withUser(ctx, fn)` — abre transação, `SET LOCAL ROLE authenticated` e grava `request.jwt.claims` com `sub` do usuário **validado no servidor**. A RLS vale.
   - `withOrg(ctx, fn)` — papel de serviço (ignora RLS) para worker/webhooks; o `organization_id` vem de fonte confiável e todo acesso precisa filtrá-lo explicitamente.
4. Claims extras **que só restringem**: `lfy_org` (organização ativa) e `lfy_max_role` (teto de papel de um API token). `app.user_org_ids()` e `app.has_role()` fazem a interseção com elas — mesmo se alguém forjasse esses claims, só perderia acesso, nunca ganharia.
5. Os mesmos helpers gravam `app.actor_kind`, `app.actor_id` e `app.request_id`, que o trigger de auditoria lê.

## Consequências
- API tokens também passam pela RLS (rodam com o usuário que criou o token, limitados à org do token e ao teto de papel). Ao remover um membro, os tokens dele são revogados.
- A conexão do app usa um papel com permissão de `SET ROLE authenticated`/`service_role`.
