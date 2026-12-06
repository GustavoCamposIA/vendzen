# Fase 8d — Agendamento só pelo agente (verificação)

Plano: [fase-8d-plano.md](fase-8d-plano.md) · Decisão: [ADR 0040](../adr/0040-agendamento-so-pelo-agente.md).

## O que já foi conferido (automático)

- `packages/core/src/ia.test.ts`: `remarcar_reuniao` entra junto com a agenda e só aceita o código do
  horário; o contexto do turno manda repetir dia, data e horário e esperar o sim; sem página não leva
  link de agenda e diz que o link do e-mail só cancela; com página, o link continua.
- `packages/core/src/agenda.test.ts`: sem página, o WhatsApp e o e-mail dizem "outro horário pelo
  WhatsApp" e o botão vira "Cancelar reunião"; o formulário grava a opção.
- `packages/db/test/agenda.test.ts`: a tela pode gravar `public_page` (insert e update) e tipo novo
  nasce com a página ligada.
- `apps/worker/test/agent.test.ts`: com a página desligada, o agente marca na conversa, remarca para
  outro horário livre (sem criar outra reunião), recusa remarcar sem reunião marcada e recusa
  horário fora da agenda.
- `apps/worker/test/booking.test.ts`: num tipo sem página, a confirmação no WhatsApp e no e-mail diz
  que outro horário é pelo WhatsApp e o link só cancela.
- `apps/web/e2e/agenda.spec.ts` (Playwright + axe): o gerente desmarca "Página pública de
  agendamento", o cartão mostra "Só pelo agente" sem o link; a página pública e a API respondem 404;
  o link do e-mail não oferece "Escolher outro horário" e o cancelamento continua funcionando.

## Roteiro do dono (na VPS)

1. Atualize em **Admin → Atualizações**.
2. **Agenda → Tipos de reunião → Editar** o tipo que o agente usa e desmarque **Página pública de
   agendamento**. Salve: o cartão mostra "Só pelo agente".
3. Abra o endereço antigo da página (`/agendar/…`) numa janela anônima: deve dar "não encontrada".
4. Em **IA → Agentes → (agente)**, confira que esse tipo está em **Marcar reuniões** e publique.
5. Pelo WhatsApp, de outro celular: peça uma reunião. O agente oferece 2 ou 3 horários, repete o
   escolhido com dia da semana, data e horário e só marca depois do seu "sim". Ele não manda link de
   agenda.
6. Chega a confirmação no WhatsApp (e no e-mail, se você deu): "Precisa de outro horário? é só
   responder aqui. Para cancelar: …".
7. Responda "quero mudar para outro dia": o agente mostra horários, confirma e remarca. Chega a
   confirmação do novo horário (e o evento do Google muda, se estiver conectado).
8. Abra o link de cancelar: só aparece **Cancelar reunião**, com o aviso de que outro horário é pelo
   WhatsApp.
