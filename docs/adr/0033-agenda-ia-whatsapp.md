# ADR 0033 — Agente marca reunião, WhatsApp da agenda e automações

- Status: aceito (2026-12-04), Fase 8b. Plano: [fase-8-plano.md](../fases/fase-8-plano.md). Base: [ADR 0032](0032-agenda-propria.md).

## Contexto
A 8a entregou a agenda, a página pública e o Google com Meet. A 8b liga a agenda ao resto do
Vendzen, como o dono escolheu no plano:
- o agente de IA marca na conversa;
- confirmação e lembretes no WhatsApp, além do e-mail;
- gatilhos de automação;
- a reunião aparece na ficha do contato e na linha do tempo do lead.

## Decisão

### 1. Tipo de reunião na versão do agente
- Coluna `ai_agent_versions.booking_event_type_id`, com FK composta (organização + id) e imutável
  depois de publicada (entra no `ai_version_guard`).
- Escolhido na aba **Agenda** do agente, salvo no rascunho como as fontes da base
  (`setAgentBookingType`). Os dois caminhos que criam rascunho copiam o tipo e as fontes.
- Excluir um tipo usado por agente é barrado pela FK (mensagem: "pause em vez de apagar").

### 2. Ferramentas `ver_horarios` e `agendar_reuniao`
- Só entram com tipo **ativo** na versão publicada (`enabledTools(..., { booking })`), como
  `buscar_conhecimento` com fonte pronta. Tipo pausado tira as ferramentas.
- **Mesma regra da página pública.** O carregamento do tipo, da semana, das reuniões e do "ocupado"
  saiu da web para `@vendzen/db` (`loadEventType`, `eventTypeSlotInputs`, `lockAgenda`). A web e o
  worker usam o mesmo, e os horários só saem de `computeSlots`.
  - O agente oferece até 30 dias.
  - O Google tem 4 s de limite e, se falhar, valem só as reuniões do Vendzen.
- **O agente nunca escreve horário de cabeça.**
  - `ver_horarios` devolve linhas `10:00 = 2026-12-10T13:00:00.000Z`.
  - `agendar_reuniao` só aceita ISO com fuso (Zod).
- **Marcar:**
  - trava a agenda de quem atende;
  - recusa uma segunda reunião futura do mesmo tipo para o contato (devolve o link de remarcar);
  - confere o horário de novo com `isSlotFree`; horário tomado devolve os próximos livres como erro
    da ferramenta;
  - grava com `source='ai_agent'`, o contato da conversa e o telefone dele;
  - guarda o e-mail no contato se ele não tinha.

  Google, e-mail e lembretes saem do `booking.sync`, como na página. A reunião fica gravada mesmo se o
  turno for descartado depois, como as outras ferramentas.
- **Contexto do turno:** traz o tipo, a duração, quem atende, o link da página e as reuniões futuras
  do contato (com o link de remarcar).
- **Guardrails:** o host do `APP_URL` passa a ser permitido (`withAgendaHost`) quando a agenda está
  ligada, para os links da página e de remarcar.
- **Teste na tela:** `ver_horarios` é real (só leitura) e `agendar_reuniao` é simulado.

### 3. WhatsApp da agenda
- Envio pelo helper novo `queueWhatsappToContact` (`apps/worker/src/jobs/outbound.ts`), o mesmo da
  ação de automação: mensagem `out/queued` com `sent_via='automation'`, então valem a fila, o anti-ban
  e o STOP.
  - O número usado é, em ordem: o da conversa mais recente do contato, senão o primeiro conectado.
  - A conversa é criada se ainda não existir.
  - Sem número, o aviso é pulado e só vai para o log.
- **Confirmação, remarcação e cancelamento:** saem na mesma transação que limpa o `notify_pending`,
  depois do Google, porque a confirmação leva o link do Meet. Valem para toda origem, inclusive o
  agente.
- **Lembretes:** job `booking.remind`, criado pelo `booking_enqueue_sync` com `run_at` 1 dia e
  1 hora antes. Só se o lembrete cair a mais de 5 min no futuro.
  - Dedupe `booking.remind:{id}:{tipo}:{epoch do início}`.
  - O job confere de novo e não manda se a reunião foi remarcada (o início difere), cancelada, já
    passou ou o tipo desligou o lembrete.
- **Por tipo de reunião:** `whatsapp_notices`, `remind_day_before` e `remind_hour_before`, todos
  ligados por padrão. O e-mail não muda.

### 4. Automações e linha do tempo
- **Gatilhos novos:** `booking.scheduled`, `booking.cancelled` e `booking.no_show`, emitidos por
  trigger com `app.emit_domain_event`. O dado leva só ids, `starts_at` e `source`.
  - Filtro opcional por tipo de reunião (`event_type_id`).
  - "Agendada" sai quando a reunião ganha contato: na hora, se o agente marcou; depois do
    `booking.sync`, se foi pela página. Assim a automação tem a quem mandar.
- **Linha do tempo do lead:** trigger grava em `lead_activities` os tipos `booking_scheduled`,
  `booking_rescheduled`, `booking_cancelled`, `booking_no_show` e `booking_done`.
- **Ficha do contato:** card "Reuniões" (as próximas primeiro).

## Consequências
- A migration `20261215000100_agenda_ia.sql` é compatível com o código da 8a: colunas novas com
  padrão, triggers só a mais e o check de gatilhos ampliado.
- Um job novo (`booking.remind`) no worker. Lembrete antigo de reunião remarcada morre sozinho, sem
  precisar apagar job.
- O agente e a página pública não podem divergir sobre horário livre: a regra é uma só.
- O que ficou fora:
  - cobrança na reunião;
  - reunião em grupo (vários convidados);
  - o agente remarcar ou cancelar pela conversa (ele manda o link de remarcar);
  - escolher a agenda do Google de destino.
