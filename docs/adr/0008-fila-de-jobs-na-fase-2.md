# ADR 0008 — Fila de jobs antecipada para a Fase 2

- Status: aceito (2026-12-02, aprovado pelo dono)

## Contexto

O plano colocava a tabela `jobs` e o worker na Fase 3, junto com o WhatsApp. A Fase 2 tem duas tarefas que não cabem numa requisição: importar planilhas grandes (dezenas de milhares de linhas, com deduplicação) e enriquecer empresas pelo CNPJ (chamada HTTP à BrasilAPI, que pode falhar ou demorar).

## Decisão

- A tabela `jobs` e o worker (ADR 0003) entram na Fase 2, em `apps/worker`.
- Jobs são criados **por trigger** no mesmo commit da mudança que os origina: importação confirmada (`imports.status = 'queued'`) e empresa com CNPJ novo. O trigger só grava a linha e faz `pg_notify`; **nunca faz HTTP**.
- `dedupe_key` com índice único parcial enquanto o job está `pending`/`running`.
- O worker pega jobs com `FOR UPDATE SKIP LOCKED`, acorda por `LISTEN leadify_jobs` (com varredura de segurança a cada poucos segundos), reprocessa com backoff exponencial e, ao esgotar as tentativas, marca `status = 'dead'` (dead-letter visível).
- O job roda com `withOrg({ orgId: job.organization_id })`, com o criador da importação como ator na auditoria.

## Consequências

- A Fase 3 só acrescenta tipos de job (envio de mensagem, mídia, webhooks), sem reescrever a importação.
- Em desenvolvimento são dois processos (`pnpm dev` sobe web e worker juntos).
- `jobs` não tem política para `authenticated`: nem a API nem a tela leem a fila diretamente; o progresso da importação aparece na própria tabela `imports`.
