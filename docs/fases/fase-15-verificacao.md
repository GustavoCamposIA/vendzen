# Fase 15 — roteiro de verificação

## Automático
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (core: `metas.test.ts`).
- `pnpm test:db`: `metas.test.ts`, isolamento entre tenants.
- E2E: `apps/web/e2e/desempenho.spec.ts`.

## Na VPS (depois de Admin → Atualizações)
1. Como gerente, **Análise → Desempenho**: a tabela lista cada pessoa que atende com os números do mês.
2. **Definir meta** → "Equipe toda", "Vendas (R$)", 50.000,00. Aparece o cartão com a barra e o ritmo.
3. **Definir meta** para um atendente, "Conversas atendidas", 30.
4. Entre como esse atendente: o **Início** mostra "Metas do mês" com a dele e a da equipe. Ele não abre
   Desempenho.
5. Marque um lead como ganho (com valor) e responda uma conversa: os números sobem ao recarregar.
6. **Baixar CSV** e abra no Excel: colunas certas, valores com vírgula.
7. No mês seguinte, **Copiar do mês anterior** traz as metas de volta.
