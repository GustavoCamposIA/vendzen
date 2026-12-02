# ADR 0001 — Monorepo e camadas

- Status: aceito (2026-12-02)

## Contexto
O mesmo comportamento (mover lead, enviar mensagem, atribuir conversa) é disparado pela tela, pela API REST, pelo agente de IA, por automações e por agentes externos via MCP. Se cada porta reimplementar a regra, RBAC e auditoria divergem.

## Decisão
Monorepo pnpm + Turborepo:

- `apps/web` — Next.js (UI, `/api/v1`, `/api/mcp`, webhooks, endpoints internos).
- `apps/worker` — processos `worker` e `scheduler` (mesmo código, comandos diferentes).
- `packages/core` — domínio puro, sem I/O: RBAC, dinheiro, envelope da API, erros, schemas Zod.
- `packages/db` — Kysely, tipos do banco, `withUser`/`withOrg`, utilidades de teste.
- `packages/tools` (Fase 4+) — registro único das operações `crm_*`; todas as portas chamam daqui.

Regra: **regra de negócio mora em `core`/`tools`**; telas e rotas só traduzem entrada/saída.

## Consequências
Mais pastas no início; em troca, "IA e MCP obedecem ao mesmo RBAC" vale por construção.
