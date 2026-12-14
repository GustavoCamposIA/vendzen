# Fase 13 — Memória do contato, sentimento e radar (plano)

Status: **entregue** em 2026-12-14, sem aprovação por fase ([roteiro aprovado](../02-roteiro.md)).
Decisão: [ADR 0044](../adr/0044-memoria-sentimento-radar.md). Roteiro: [fase-13-verificacao.md](fase-13-verificacao.md).

## Entregas
1. **Memória do contato** — migration `20261224000100_memoria_sentimento.sql`: `contact_memories`
   (RLS pela visibilidade do contato; atendente escreve; apaga quem escreveu ou gerente; auditada),
   ferramenta `lembrar` na lista da versão. Core: `AI_TOOL_DEFINITIONS.lembrar`, `sameMemory`,
   `MEMORY_CONTEXT_LIMIT`/`MEMORY_AI_LIMIT`, `buildTurnContext({ memories })`. Worker: `remember` no
   turno, `contactMemories` no turno e no follow-up. Tela: cartão **Memória** na ficha do contato.
2. **Sentimento** — `organizations.sentiment_enabled`, `conversations.sentiment|sentiment_reason|sentiment_at`,
   trigger `message_sentiment` → job `conversation.analyze` (`apps/worker/src/jobs/sentiment.ts`).
   Core: `sentimentPrompt`/`parseSentiment`. Tela: cartão **Leitura de sentimento** em Configurações → IA.
3. **Radar** — `/atendimento/radar` (nav "Radar" em Atendimento): `getRadar` (`server/services/radar.ts`,
   `withUser`), regras em `packages/core/src/radar.ts`, tempo real por `conversation`/`message`.
4. **Pacotes** do hub na versão 2 (agentes com `lembrar`). Provedor falso: `[lembrar] fato` e leitura de
   sentimento (`[irritado]`, `[negativo]`, `[sentimento-quebrado]`).

## Testes
- Core: `radar.test.ts` (sinais, ordem, prompt, parse, memória no contexto, entrada da ferramenta).
- Banco: `memoria-radar.test.ts` (RLS por carteira e tenant, leitor, apagar, sentimento não gravável,
  lista de ferramentas, só admin liga); `lgpd.test.ts` cobre memória e motivo do sentimento.
- Worker: `memoria-sentimento.test.ts` (chama os handlers direto, sem drenar a fila).
- E2E: `memoria-radar.spec.ts` (ficha do contato e radar, com axe).
