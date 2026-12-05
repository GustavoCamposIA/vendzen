# Fase 8 — Agenda própria com Google Meet (plano)

- Status: **aprovado** pelo dono em 2026-12-04 ("Pode começar"). Começa pela 8a.
- 8a feita em 2026-12-04: [ADR 0032](../adr/0032-agenda-propria.md) (o que mudou em relação a este plano) e
  [roteiro de verificação](fase-8a-verificacao.md).
- 8b feita em 2026-12-04: [ADR 0033](../adr/0033-agenda-ia-whatsapp.md) e
  [roteiro de verificação](fase-8b-verificacao.md).
- Decisões do dono (2026-12-04):
  - o cliente marca pelo **link público** e pelo **agente de IA na conversa**;
  - **agenda Google completa**: lê os horários ocupados e cria o evento com o Meet;
  - avisos por **e-mail + WhatsApp**;
  - agenda **por pessoa**; rodízio entre várias pessoas fica para depois.

## Objetivo
Substituir o Calendly dentro do Vendzen. Cada pessoa da equipe:
- configura os próprios tipos de reunião ("Diagnóstico – 40 min") e os horários em que atende;
- conecta a conta Google;
- manda um link.

O cliente marca pela página ou direto no WhatsApp, com o agente. O Vendzen:
- cria o evento no Google Agenda com o link do Meet;
- manda a confirmação e os lembretes;
- põe a reunião no contato e no lead do CRM.

## O que aparece

### Para a equipe
- **Agenda** (menu novo):
  - as reuniões da semana, em lista e em grade;
  - filtro por pessoa (o gerente vê todas);
  - ao abrir uma reunião: o contato, o lead, as respostas do formulário, o link do Meet e os botões
    Remarcar, Cancelar e "Não compareceu".
- **Agenda → Tipos de reunião**, cada um com:
  - nome, duração e descrição;
  - onde é: Google Meet, telefone, presencial com endereço, ou outro link;
  - intervalo antes e depois;
  - antecedência mínima ("só com 4 h de antecedência");
  - até quantos dias à frente;
  - limite por dia;
  - perguntas do formulário: nome, e-mail e WhatsApp sempre; as outras você escolhe;
  - etapa do funil para onde o lead vai ao agendar (ex.: "Reunião agendada");
  - textos dos avisos;
  - pausar ou ativar, e o link para copiar.
- **Agenda → Horários**:
  - a semana padrão (ex.: seg a sex, 9h–12h e 14h–18h), no fuso da pessoa;
  - exceções por data (folga, feriado, horário diferente num dia).
- **Minha conta → Google Agenda**:
  - conectar ou desconectar a conta Google;
  - escolher em qual agenda os eventos são criados;
  - escolher quais agendas contam como "ocupado".

### Para o cliente
- **Página pública** `/agendar/{empresa}/{tipo}`:
  - logo e cores da empresa;
  - calendário com os dias livres, depois os horários do dia, no fuso do navegador da pessoa;
  - o formulário;
  - "Reunião confirmada", com o botão para pôr na agenda dela.

  Funciona no celular e passa no axe.
- **E-mail de confirmação** com:
  - data, hora e o link do Meet;
  - o convite em `.ics` (abre no Gmail, Outlook e celular);
  - links de remarcar e cancelar.

  Também vai e-mail ao remarcar e ao cancelar. O Google manda o convite dele também, porque a
  pessoa entra como convidada do evento.
- **WhatsApp**: confirmação logo depois de marcar, lembrete no dia anterior e lembrete 1 h antes.
  Todos são configuráveis por tipo e podem ser desligados. Seguem a fila com anti-ban e respeitam o
  STOP. Sem WhatsApp do contato ou sem número conectado, o passo é pulado.
- **Remarcar e cancelar** pelo link do e-mail. O cliente escolhe outro horário na mesma página,
  sem login.

### Com o agente de IA
- Duas ferramentas novas para o agente, ligadas na versão, como as outras:
  - `ver_horarios`: os próximos horários livres do tipo de reunião do agente. Ele oferece 2 ou 3 na
    conversa: "Tenho quinta às 10h ou às 15h, qual fica melhor?".
  - `agendar_reuniao`: marca o horário escolhido com o nome e o e-mail do cliente. Ele confirma no
    chat, e o resto (Google, e-mail, lembretes) sai igual ao da página.
- Na versão do agente se escolhe **qual tipo de reunião** ele marca. A versão publicada não muda,
  como hoje.
- Se o horário foi tomado no meio da conversa, a ferramenta devolve os próximos livres. O agente
  nunca inventa horário.
- O link da página continua disponível. Para o cliente que prefere escolher sozinho, o agente manda
  o link, e o domínio do Vendzen já fica nos links permitidos.

### Automações e CRM
- A reunião aparece na linha do tempo do contato e do lead.
- Ao agendar, o lead vai para a etapa escolhida no tipo de reunião. Se o contato não existir, é
  criado sem duplicar, por telefone ou e-mail, igual à captação.
- Gatilhos novos nas automações: **Reunião agendada**, **Reunião cancelada** e **Não compareceu**.

## Como fica por dentro

### Tabelas
Todas com `organization_id`, RLS, auditoria por trigger e fixtures nos dois tenants.
- `calendar_connections`: conta Google por pessoa.
  - `refresh_token_enc` fica cifrado com `integrationSecretKeys` e não recebe grant de SELECT.
  - Também guarda o e-mail Google, a agenda de destino, as agendas que contam como ocupado e o
    status.
- `booking_event_types`: os tipos de reunião, com `slug` único por pessoa na empresa.
- `availability_schedules` e `availability_overrides`: a semana padrão (regras em jsonb, com fuso) e
  as exceções por data.
- `bookings`:
  - quem atende, o tipo, o contato, o lead, início e fim, `status` (`agendada`, `cancelada`,
    `nao_compareceu`, `realizada`), as respostas, o `meet_url`, o `google_event_id`, a origem
    (`pagina`, `ai_agent`, `equipe`) e `manage_token_hash`;
  - **horário dobrado é impossível no banco**: `exclude using gist` sobre (pessoa, intervalo) para
    as reuniões agendadas (`btree_gist`);
  - entra na cascata da LGPD (`app.erase_contact`), na exportação e no teste que varre as colunas.

### Regras puras em `@vendzen/core` (`agenda.ts`, com testes)
- `computeSlots`: horários livres a partir de:
  - a semana, as exceções e o fuso;
  - a duração, os intervalos, a antecedência, o limite de dias e o limite por dia;
  - o que já está agendado e o "ocupado" do Google.
- Validação dos tipos de reunião e dos horários.
- Os textos dos avisos com `{nome}`, `{data}`, `{hora}` e `{link}`.
- O `.ics`.

### Google
- Login OAuth da plataforma: `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` no `.env`. Quem instala
  cria o projeto no Google Cloud uma vez; a skill de instalação ensina passo a passo, e `set-env.sh`
  grava o segredo.
- Escopos mínimos: `calendar.events` e `calendar.freebusy`.
- O app no Google precisa estar **publicado** ("Em produção"), não em "Teste": em teste, o Google
  derruba a conexão a cada 7 dias. Sem a verificação do Google aparece um aviso na hora de conectar,
  e o limite é de 100 contas, o que basta para uma instalação própria.
- Quem fala com o Google:
  - **"Ocupado" (freebusy)**: a página pública e a ferramenta do agente, na hora, com tempo
    limite. Se o Google falhar, valem só as reuniões do Vendzen, e um aviso aparece para a equipe.
  - **Criar, mudar e apagar o evento com o Meet**: o worker, pelo job `booking.google_sync`. O job
    nasce por trigger no mesmo commit da reunião, porque trigger nunca faz HTTP. Isso acontece em
    segundos; a confirmação na tela não espera o Google.
- Sem Google conectado: a agenda funciona com os horários do Vendzen, e o local vira o que estiver
  no tipo de reunião (telefone, endereço ou link).

### E-mail e WhatsApp
- O e-mail passa a sair também do worker, pelo job `booking.notify`, com o mesmo SMTP da
  instalação. O envio de e-mail sai do `apps/web` para um pacote comum, para web e worker usarem.
- Os lembretes viram jobs com `run_at` no horário certo. Remarcar ou cancelar troca e anula os jobs
  (`dedupe_key` por reunião e aviso).
- O WhatsApp vai como mensagem `out/queued` com `sent_via='automation'`: vale o anti-ban, vale o
  STOP, e aparece na conversa do contato.

### Página pública
- Rotas `/agendar/...` sem login. A empresa e o tipo vêm do caminho e são resolvidos no servidor,
  com service role filtrado pela empresa encontrada.
- Proteções:
  - rate limit por IP;
  - campo isca e tempo mínimo de preenchimento, como na captação;
  - limite de reuniões futuras por e-mail ou telefone.
- O link de remarcar e cancelar leva um token aleatório. No banco fica só o hash, e o link vence
  quando a reunião acaba.

### Permissões
- `calendar.own`, para atendente, gerente e admin: configurar a própria agenda, conectar o Google e
  ver e mexer nas próprias reuniões.
- `calendar.manage`, para gerente e admin: ver e mexer na agenda de todos e criar tipos de reunião
  para outra pessoa.
- Leitor vê as reuniões dos contatos que já vê, sem mexer.
- O agente marca com `actor_kind='ai_agent'`, na agenda do dono do tipo de reunião.

### API `/api/v1`
- `GET /booking-types`, `GET /bookings` com filtros, `POST /bookings` (idempotente) e
  `POST /bookings/:id/cancel`.
- Mesmo envelope, snake_case e datas UTC de sempre.

## Fora desta fase
- Rodízio entre várias pessoas e reunião em grupo.
- Pagamento para agendar.
- Outlook e Zoom.
- Sincronizar os dois lados, isto é, mudar no Google e refletir no Vendzen. Nesta fase o Vendzen é
  a fonte: se o evento for apagado no Google, a reunião continua no Vendzen.
- Widget para colar no site. O link já serve; o widget fica para depois.

## Entregas
Dividida em duas, cada uma com migrations, testes e roteiro em `docs/fases/`:

**8a — Agenda, página e Google**
1. Migrations: tabelas, RLS, grants por coluna, `exclude` contra horário dobrado, triggers de
   auditoria e de job, cascata LGPD, seed nos dois tenants. Testes de banco: isolamento, horário
   dobrado e LGPD.
2. `@vendzen/core`: `computeSlots`, validações, `.ics` e textos, com testes. E-mail num pacote comum.
3. Google: conectar (OAuth), freebusy e o job `booking.google_sync` com Meet. Testes com o Google
   simulado.
4. Telas: Agenda, Tipos de reunião, Horários e Google na conta. Item no menu.
5. Página pública, confirmação, remarcar e cancelar. E-mails com `.ics`.
6. E2E (página pública, agenda da equipe, axe) e roteiro do dono.

**8b — Agente, WhatsApp e automações**
1. Ferramentas `ver_horarios` e `agendar_reuniao`, com o tipo de reunião escolhido na versão do
   agente. Testes com o provedor falso.
2. Lembretes e confirmação no WhatsApp (jobs com `run_at`, anti-ban, STOP).
3. Gatilhos novos nas automações e a reunião na linha do tempo do contato e do lead.
4. Skill de instalação (projeto no Google Cloud), CLAUDE.md, ADR 0033 e roteiro do dono.
