# ADR 0011 — Tempo real por SSE do nosso servidor (sinais, não dados)

- Status: aceito (2026-12-02), Fase 3a
- Substitui, nesta parte, a spec §1 ("Realtime: `postgres_changes` para inbox/kanban")

## Contexto
A inbox precisa mostrar mensagem nova em menos de 2 s, e o kanban deixa de atualizar a cada 30 s.

O Supabase Realtime aplica a RLS com o JWT do usuário, mas aqui a sessão fica em cookie `HttpOnly` (ADR 0005). O JavaScript do navegador não tem esse token.

As saídas seriam:
- expor o token no navegador, o que desfaz a ADR 0005;
- emitir um token curto só para o Realtime, o que exige assinar JWT com a chave do Supabase dentro do app e manter a RLS do Realtime alinhada com a nossa;
- usar `postgres_changes`, que reavalia a RLS de cada mudança para cada assinante e escala mal com inbox movimentada.

## Decisão
- **Sinais, não dados.** Os triggers chamam `app.emit_signal(org, kind, id)`, que faz `pg_notify('leadify_events', …)` com `{org, kind, id, conversation?}`. O sinal **nunca** carrega conteúdo (texto, nome, telefone).
- **Uma conexão de `LISTEN` por processo do app** (`src/server/realtime.ts`). Ela repassa os sinais para as conexões SSE abertas.
- **`GET /api/realtime`** (Server-Sent Events, runtime Node):
  - exige sessão (`requireOrg`), igual a qualquer tela;
  - só repassa sinais da organização ativa daquela sessão;
  - manda heartbeat a cada 25 s;
  - o navegador reconecta sozinho (`EventSource`).
- **O cliente recarrega pelas rotas normais.** Ao receber "conversa X mudou", a tela busca a conversa pelo servidor, com `withUser`. A RLS decide o que a pessoa vê. Um sinal entregue a quem não vê a conversa não revela nada além de "algo mudou nesta organização".
- **Kanban:** o sinal `lead` dispara `router.refresh()` com debounce. O polling de 30 s vira rede de segurança de 5 minutos.

## Consequências
- Não há dependência nova nem segredo novo no navegador. A autorização continua num lugar só (a RLS via `withUser`).
- Cada processo do app segura uma conexão extra no Postgres para o `LISTEN`.
- `NOTIFY` só é entregue depois do commit, e um sinal perdido numa reconexão não traz dados errados: a tela recarrega ao reconectar.
- Com várias instâncias do app, cada uma escuta o mesmo canal. Não precisa de Redis.
- Payload de `NOTIFY` tem limite de 8 kB, que nunca é atingido porque só vão ids.
- Se um dia o volume pedir, troca-se o transporte (Supabase Broadcast, Redis) sem mudar as telas: o contrato é "sinal → recarregar".
