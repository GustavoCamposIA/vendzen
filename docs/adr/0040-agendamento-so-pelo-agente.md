# ADR 0040 — Agendamento só pelo agente

- Status: aceito (2026-12-06), Fase 8d. Plano: [fase-8d-plano.md](../fases/fase-8d-plano.md). Base:
  [ADR 0032](0032-agenda-propria.md) (agenda própria) e [ADR 0033](0033-agenda-ia-whatsapp.md)
  (agente marca na conversa).

## Contexto
O agente já marcava reuniões na conversa (Fase 8b), mas todo tipo de reunião ativo também tinha a
página pública `/agendar/{empresa}/{tipo}`, e o agente oferecia esse link ("se preferir escolher
sozinho"). O dono quer que o cliente não agende sozinho: o agente confirma dia e horário pela agenda
livre e ele mesmo marca. Pausar o tipo fechava a página, mas tirava a agenda do agente junto. E o
agente não sabia remarcar: mandava o link do e-mail.

## Decisão
- **`booking_event_types.public_page`** (boolean, default `true`, grant de insert/update para
  `authenticated`). Interruptor "Página pública de agendamento" no formulário do tipo; desligado, o
  cartão mostra "Só pelo agente" e esconde o link.
- **Página desligada**: `getPublicType`, `publicSlots` e `createPublicBooking` tratam o tipo como
  inexistente (404). O agente continua marcando: ele depende só de `status = 'ativo'`.
- **O agente não manda link de agenda** quando o tipo não tem página (`pageUrl` = null no contexto do
  turno e no teste do agente) e o contexto diz que quem marca é ele.
- **Confirmação antes de marcar ou remarcar** (vale com ou sem página): o contexto do turno e a
  descrição de `agendar_reuniao` mandam repetir dia da semana, data, horário e fuso e só chamar a
  ferramenta depois de um sim claro.
- **Ferramenta `remarcar_reuniao`** (entra com `ver_horarios`/`agendar_reuniao` em `enabledTools`):
  muda a reunião futura do contato naquele tipo para um código de `ver_horarios`. Trava a agenda de
  quem atende (`lockAgenda`), confere com `isSlotFree` ignorando a própria reunião e atualiza o
  horário; o trigger existente dispara o `booking.sync` (Google, e-mail e WhatsApp de remarcação) e
  os lembretes novos.
- **Link do e-mail** (`/reuniao/{id}`) num tipo sem página: só cancela. "Escolher outro horário" some,
  `managedSlots`/`rescheduleManaged` respondem 409 e o texto manda responder no WhatsApp. E-mail,
  WhatsApp e evento do Google trocam "Remarcar ou cancelar" por "outro horário pelo WhatsApp;
  cancelar pelo link" (`bookingManageLine`/`bookingManageAction` em `@vendzen/core`).

## Consequências
- O dono escolhe por tipo: um tipo pode ter página (para campanhas, por exemplo) e outro ser só do
  agente.
- A equipe continua marcando e remarcando pela agenda do Vendzen; nada muda para ela.
- Migration compatível com o código anterior: coluna nova com default; o código antigo a ignora (e
  com ela desligada, voltaria a mostrar a página até a atualização chegar).
