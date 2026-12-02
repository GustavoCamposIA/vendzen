# ADR 0004 — Status de conversa separado do responsável; responsável polimórfico com FKs

- Status: aceito (2026-12-02); implementação nas Fases 2–3

## Decisão
1. `conversations.status` = `open | pending | resolved | closed | archived`. "Assumida" e "IA atendendo" são derivados de `assignee_kind`, não estados.
2. Responsável humano **ou** IA (leads, conversas, tarefas) usa `*_kind` + `*_user_id` + `*_agent_id` com `CHECK` exigindo coerência — nunca um `owner_id` genérico sem FK.
3. `leads.rank` é texto (fractional indexing); `stages.position` segue numérico.

## Consequências
Estados impossíveis (ex.: `ai_handling` com responsável humano) deixam de ser representáveis.
