# ADR 0007 — RLS sem FORCE e Next.js sem Cache Components

- Status: aceito (2026-12-02)

## 1. RLS habilitada, mas sem `FORCE ROW LEVEL SECURITY`

O plano previa `FORCE`. Na prática, as funções `SECURITY DEFINER` (criar organização, aceitar convite, trigger de auditoria) rodam como dono das tabelas; com `FORCE`, elas também ficariam sujeitas à RLS e precisariam de políticas especiais para o dono, o que complica e esconde regras.

**Decisão:** `ENABLE ROW LEVEL SECURITY` em toda tabela; sem `FORCE`. A proteção contra "consulta sem contexto" vem de:
- a instância Kysely não é exportada por `@vendzen/db`; só `withUser` / `withOrg` / `withService`;
- regra de lint bloqueia `pg` e `new Kysely` no app;
- o teste de isolamento (`packages/db/test`) é gate de CI e cobre toda tabela com `organization_id` automaticamente.

## 2. `cacheComponents` desligado no Next.js 16

Quase toda tela do Vendzen depende do usuário e da organização. Cache de servidor (`use cache`) com chave errada vazaria dados entre tenants; o ganho de desempenho não compensa nesta fase.

**Decisão:** `cacheComponents` e `partialPrefetching` desligados; páginas autenticadas são dinâmicas. Revisitar para páginas públicas (marketing) se surgirem.

## 3. i18n

`next-intl` sem prefixo de idioma na URL. Navegação, erros e textos comuns já estão em `apps/web/messages/pt-BR.json`; textos das telas da Fase 1 ainda estão no código. Antes de lançar EN/ES, extrair para `messages/`.
