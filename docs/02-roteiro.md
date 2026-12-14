# Roteiro depois da Fase 12

Aprovado pelo dono em 2026-12-14: fazer as fases abaixo **em sequência, sem aprovação por fase**. Cada uma
sai completa (plano curto, ADR, migrations compatíveis, testes, roteiro de verificação) e vai para o `main`
quando typecheck, lint e testes passam. A VPS só muda quando o dono clica em **Admin → Atualizações**.

| Fase | O que entrega | Item da spec (§8) |
|---|---|---|
| 13 | Memória do agente sobre o contato, sentimento da conversa e **radar** de conversas em risco | 6 |
| 14 | Catálogo de produtos/procedimentos e **propostas em PDF** enviadas no WhatsApp | 8 |
| 15 | **Metas** da equipe e relatórios de desempenho | 8 |
| 16 | **Voltar versão** do agente (rollback) e **habilidades** reutilizáveis entre agentes | 6 e 7 |
| 17 | **Servidor MCP**: Claude e outros agentes usam o Vendzen pelas mesmas permissões da API | 7 |

Ficam para um pedido novo (precisam de contas do dono para testar de verdade): WhatsApp oficial (Meta Cloud
API), conversões de anúncios (Meta e Google), Nuvemshop e auto-aprimoramento do agente com aprovação humana.
