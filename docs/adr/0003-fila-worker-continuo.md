# ADR 0003 — Fila com worker contínuo (não cron)

- Status: aceito (2026-12-02); implementação na Fase 3

## Contexto
A spec pedia `event_log` drenado por cron. Com cron de 1 min, o critério "mensagem na inbox em < 2 s" e o debounce do agente não fecham.

## Decisão
- `event_log` recebe eventos externos com `unique(organization_id, external_id)` (idempotência).
- `jobs` guarda trabalho com `run_at`, `dedupe_key`, tentativas e `status` (`dead` = dead-letter visível na UI).
- O worker fica de pé, acorda por `LISTEN/NOTIFY` (trigger só faz `pg_notify`, nunca HTTP) e pega jobs com `FOR UPDATE SKIP LOCKED`; polling de 1 s como rede de segurança.
- O scheduler apenas enfileira jobs por tempo (follow-up, lembretes, limpeza, partições de auditoria).

## Consequências
Sem dependência extra (Redis só para rate limit). Debounce = empurrar o `run_at` do job pendente da conversa.
