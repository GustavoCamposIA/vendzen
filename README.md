# Leadify

Sistema operacional de vendas com agentes de IA, nativo em WhatsApp: pessoas e agentes de IA atendem, qualificam e movem leads no funil lado a lado, com governança, auditoria e LGPD.

**Estado:** Fase 3b (operação do atendimento) — setores com rodízio e fila, transferência com motivo no histórico, notas internas, respostas rápidas com `/`, rascunho automático, adiar, tempo de espera, proteção anti-ban do número (limites, horário, aquecimento, intervalo) com motivo visível, descadastro por STOP, rate limit da API e retenção de mídia. Sobre a Fase 3a (canal WhatsApp e inbox): números pareados por QR via WAHA, inbox em tempo real com mídia, respostas e status de entrega, lead criado na etapa de entrada e a API da inbox. Por baixo, a Fase 2 (contatos, funil e kanban) sobre a fundação da Fase 1 (contas, organizações, papéis, RLS, convites, MFA, API `/api/v1` com tokens, auditoria, admin da plataforma), agora com contatos (CPF cifrado, mesclagem, anonimização), empresas (enriquecimento pelo CNPJ), funis com vocabulário próprio, kanban acessível por teclado, página do lead (linha do tempo, notas, anexos), tarefas recorrentes, importação de CSV/XLSX pelo worker e a API do CRM.

## Rodando localmente

Pré-requisitos: Node 22+, pnpm (via `corepack enable pnpm`) e **Docker Desktop** (o Supabase local roda em containers).

```bash
pnpm install
pnpm db:start      # sobe o Supabase local, aplica migrations e o seed
pnpm env:local     # cria apps/web/.env.local com as chaves locais (ou acrescenta as que faltam)
pnpm waha:start    # WhatsApp: sobe o WAHA em http://127.0.0.1:3100 (pare com pnpm waha:stop)
pnpm dev           # web em http://localhost:3000 + worker da fila de jobs
```

- E-mails de desenvolvimento: http://127.0.0.1:54324
- Usuários de teste (senha `Leadify-dev-123`): `admin@sorriso.test`, `gerente@sorriso.test`, `atendente@sorriso.test`, `leitor@sorriso.test` (e os mesmos em `@horizonte.test`); admin da plataforma: `plataforma@leadify.test`.

## Testes

```bash
pnpm lint && pnpm typecheck && pnpm test   # sem banco
pnpm test:db                               # isolamento entre tenants e invariantes (precisa do Supabase local)
pnpm test:e2e                              # jornadas críticas + acessibilidade (sobe app e worker)
```

## Documentação

- [Especificação](docs/00-especificacao.md) · [Plano técnico](docs/01-plano.md) · [Decisões (ADRs)](docs/adr/)
- Roteiros de verificação: [Fase 1](docs/fases/fase-1-verificacao.md) · [Fase 2](docs/fases/fase-2-verificacao.md) · [Fase 3a](docs/fases/fase-3a-verificacao.md) · [Fase 3b](docs/fases/fase-3b-verificacao.md)
- Convenções para quem desenvolve (humanos e agentes): [CLAUDE.md](CLAUDE.md)
