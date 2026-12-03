# Desenvolvimento

Como rodar o Vendzen no seu computador para mexer no código. Para instalar numa VPS, veja o
[README](../README.md). As convenções que valem para qualquer mudança (humanos e agentes) estão no
[CLAUDE.md](../CLAUDE.md).

## Pré-requisitos

- Node 22+ e pnpm (`corepack enable pnpm`).
- **Docker Desktop**: o Supabase local e o WAHA rodam em contêineres.

## Rodando

```bash
pnpm install
pnpm db:start      # sobe o Supabase local, aplica migrations e o seed
pnpm env:local     # cria apps/web/.env.local com as chaves locais (ou acrescenta as que faltam)
pnpm waha:start    # WhatsApp: sobe o WAHA em http://127.0.0.1:3100 (pare com pnpm waha:stop)
pnpm dev           # web em http://localhost:3000 + worker da fila de jobs
```

- E-mails de desenvolvimento: http://127.0.0.1:54324
- Usuários de teste (senha `Vendzen-dev-123`): `admin@sorriso.test`, `gerente@sorriso.test`,
  `atendente@sorriso.test`, `leitor@sorriso.test` (e os mesmos em `@horizonte.test`); admin da
  plataforma: `plataforma@vendzen.test`.
- O seed usa um provedor de IA **falso** (respostas determinísticas). Para conversar com o Claude de
  verdade, cadastre uma chave em Configurações → IA.

## Testes

```bash
pnpm lint && pnpm typecheck && pnpm test   # sem banco
pnpm test:db                               # isolamento entre tenants e invariantes (Supabase local; pare o pnpm dev)
pnpm test:e2e                              # jornadas críticas + acessibilidade (sobe app e worker sozinho)
```

O CI (`.github/workflows/ci.yml`) roda tudo isso, mais o `shellcheck` dos scripts de `infra/`. Commits
verdes no `main` publicam as imagens de produção no GHCR.

## Estrutura

```
apps/web            Next.js: telas, /api/v1, server actions
apps/worker         processo contínuo da fila `jobs` (WhatsApp, IA, automações, LGPD…)
packages/core       domínio puro: RBAC, erros, schemas, crypto
packages/db         Kysely + testes de RLS
packages/channels   WAHA (WhatsApp)
packages/ai         camada própria de LLM (Anthropic/AIsa) e loop de ferramentas
infra/              produção: compose, Dockerfile, Caddy, scripts de instalação e operação
supabase/           migrations, seed, templates de e-mail
docs/               especificação, plano, ADRs, roteiros de cada fase, manual de operação
```

## Como o projeto evolui

- Entregas em fases, cada uma com migrations, testes e um roteiro manual em `docs/fases/`.
- Mudança de escopo ou de decisão vira uma ADR curta em `docs/adr/`.
- Migrations precisam ser compatíveis com o código anterior (o `update.sh` volta imagens, não
  migrations). Veja `docs/operacao.md`, seção 3.
