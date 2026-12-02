# Leadify

Sistema operacional de vendas com agentes de IA, nativo em WhatsApp: pessoas e agentes de IA atendem, qualificam e movem leads no funil lado a lado, com governança, auditoria e LGPD.

**Estado:** Fase 1 (fundação) — contas, organizações, papéis, RLS, convites, MFA, API `/api/v1` com tokens, auditoria e área de admin da plataforma.

## Rodando localmente

Pré-requisitos: Node 22+, pnpm (via `corepack enable pnpm`) e **Docker Desktop** (o Supabase local roda em containers).

```bash
pnpm install
pnpm db:start      # sobe o Supabase local, aplica migrations e o seed
pnpm env:local     # cria apps/web/.env.local com as chaves locais
pnpm dev           # http://localhost:3000
```

- E-mails de desenvolvimento: http://127.0.0.1:54324
- Usuários de teste (senha `Leadify-dev-123`): `admin@sorriso.test`, `gerente@sorriso.test`, `atendente@sorriso.test`, `leitor@sorriso.test` (e os mesmos em `@horizonte.test`); admin da plataforma: `plataforma@leadify.test`.

## Testes

```bash
pnpm lint && pnpm typecheck && pnpm test   # sem banco
pnpm test:db                               # isolamento entre tenants e invariantes (precisa do Supabase local)
pnpm test:e2e                              # jornadas críticas + acessibilidade
```

## Documentação

- [Especificação](docs/00-especificacao.md) · [Plano técnico](docs/01-plano.md) · [Decisões (ADRs)](docs/adr/)
- [Roteiro de verificação da Fase 1](docs/fases/fase-1-verificacao.md)
- Convenções para quem desenvolve (humanos e agentes): [CLAUDE.md](CLAUDE.md)
