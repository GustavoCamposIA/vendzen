# ADR 0021 — Reagir e apagar mensagem pelo menu da conversa

- Status: aceito (2026-12-03), complemento da Fase 3a.

## Contexto
O dono quer, no botão direito da mensagem, as ações do WhatsApp: reagir com emoji e apagar. A regra da Fase 3a é que enviar mensagem passa pela fila (`out/queued` + worker com anti-ban). Reação e "apagar para todos" não são mensagens novas: não contam para o anti-ban e a pessoa espera ver o resultado na hora.

## Decisão
1. **Menu do botão direito** (e tecla de menu / toque longo) em cada balão: 6 reações rápidas (`QUICK_REACTIONS`), Responder, Copiar texto e Apagar para todos.
2. **Reagir e apagar chamam o WAHA direto da server action** (`reactToMessage` / `revokeMessage`), sem fila: `PUT /api/reaction` e `DELETE /api/{sessão}/chats/{chat}/messages/{id}`. Antes, a RLS confirma que a pessoa vê a mensagem; depois, a gravação (`reactions.me`, `revoked_at`) vai por `asOrg`. O webhook que volta do WhatsApp só confirma o mesmo estado.
3. **Reagir**: `inbox.reply`, em mensagem do contato ou nossa já entregue ao WhatsApp. Escolher a mesma reação de novo tira a reação.
4. **Apagar para todos** (`canRevokeMessage`): só mensagem enviada pelo número, já entregue ao WhatsApp, até **60 horas** depois (prazo do WhatsApp), por quem enviou ou por gerente/admin (que também apaga as da IA). Grava `audit_log` (`messages.revoked`). O texto continua no banco, marcado como apagado ("Você apagou esta mensagem").
5. **Mensagem do contato não é apagada**: o WhatsApp não deixa apagar para todos, e "apagar só para mim" esconderia histórico da equipe. Fica para depois, se pedirem.

## Consequências
- Número desconectado → reagir e apagar são recusados com aviso, sem fila para tentar depois.
- Sem anti-ban para reações: um volume anormal de reações não é limitado (aceito: é ação manual, uma por clique).
