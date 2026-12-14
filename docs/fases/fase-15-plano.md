# Fase 15 — Metas da equipe e desempenho (plano)

Status: **entregue** em 2026-12-14, sem aprovação por fase ([roteiro aprovado](../02-roteiro.md)).
Decisão: [ADR 0046](../adr/0046-metas-desempenho.md). Roteiro: [fase-15-verificacao.md](fase-15-verificacao.md).

## Entregas
1. **Banco** — migration `20261226000100_metas.sql`: `team_goals` (RLS, grants por coluna, auditoria,
   membro ativo não leitor, uma por métrica/pessoa/mês). Seed com metas nos dois tenants.
2. **Core** — `metas.ts`: métricas e rótulos, `monthElapsed`, `goalProgress`, `goalInputSchema`,
   `performanceCsv`; permissão `goals.manage` (gerente).
3. **Web** — `server/services/performance.ts` (somas por pessoa, metas com progresso, salvar/apagar/
   copiar do mês anterior); `/analise/desempenho` (+ `csv`); cartão "Metas do mês" no Início.

## Testes
- Core: `metas.test.ts`. Banco: `metas.test.ts` + isolamento. E2E: `desempenho.spec.ts` (com axe).
