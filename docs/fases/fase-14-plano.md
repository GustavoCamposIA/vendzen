# Fase 14 — Catálogo e propostas em PDF (plano)

Status: **entregue** em 2026-12-14, sem aprovação por fase ([roteiro aprovado](../02-roteiro.md)).
Decisão: [ADR 0045](../adr/0045-catalogo-propostas.md). Roteiro: [fase-14-verificacao.md](fase-14-verificacao.md).

## Entregas
1. **Banco** — migration `20261225000100_catalogo_propostas.sql`: `catalog_items`, `proposals`,
   `proposal_items` (RLS, grants por coluna, auditoria), número por empresa, totais e máquina de status
   por trigger, aviso `proposta`, linha do tempo `proposal_*`, ferramenta `ver_catalogo` na lista da
   versão, LGPD (`erase_contact` → `erase_contact_memoria`). Seed com itens e propostas nos dois tenants.
2. **Core** — `propostas.ts` (status efetivo com validade, botões por status, schemas, texto do WhatsApp,
   nome do arquivo, `pdfSafeText`, catálogo para o agente), permissões `catalog.manage`/`proposals.write`,
   `proposalViewToken` em `pii.ts`, ferramenta `ver_catalogo` em `ia.ts`.
3. **Web** — `/crm/catalogo`, `/crm/propostas` (lista com filtros e números), `/crm/propostas/[id]`
   (itens do catálogo ou avulsos, desconto, validade, observações, PDF, enviar pelo WhatsApp, marcar
   aceita/recusada, voltar para rascunho), cartão **Propostas** no contato e no lead; público
   `/proposta/[id]` e `/proposta/[id]/pdf`. PDF em `server/pdf/proposal-pdf.ts` (`pdf-lib`).
4. **Worker** — `ver_catalogo` no turno do agente (`seeCatalog`, busca com `app.search_norm`).

## Testes
- Core: `propostas.test.ts`. Banco: `catalogo-propostas.test.ts`, `lgpd.test.ts` (propostas no apagamento).
- Worker: `memoria-sentimento.test.ts` (catálogo pelo agente). E2E: `propostas.spec.ts` (com axe).
