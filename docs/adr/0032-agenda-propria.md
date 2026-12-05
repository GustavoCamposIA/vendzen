# ADR 0032 — Agenda própria com Google Meet

- Status: aceito (2026-12-04), Fase 8a. Plano: [fase-8-plano.md](../fases/fase-8-plano.md).

## Contexto
O dono pediu um módulo "igual ao Calendly" dentro do Vendzen: cada pessoa configura a agenda, manda um
link, o cliente marca, o Google Agenda recebe o evento com o Meet e os e-mails saem sozinhos. O plano
da Fase 8 foi aprovado; esta ADR registra como a 8a foi feita e onde ela se afasta do plano.

## Decisão
1. **Tabelas** (migration `20261214000100_agenda.sql`): `calendar_connections`,
   `booking_event_types`, `availability_schedules` e `bookings`, todas com RLS, auditoria por trigger
   e fixtures nos dois tenants.
   - **Horário dobrado é impossível no banco**: `exclude using gist` (`bookings_no_overlap`) sobre quem
     atende + intervalo (com os intervalos antes/depois) para as reuniões `agendada`.
   - O trigger `booking_before_write` define quem atende e copia título e local do tipo. O trigger
     `booking_enqueue_sync` cria o job no mesmo commit. Trigger nunca faz HTTP.
2. **Um job só, `booking.sync`** (no lugar de `booking.google_sync` + `booking.notify`), com três passos
   idempotentes:
   - liga ao CRM: acha o contato por telefone ou e-mail, como a captação (`findContact`), ou cria; move
     o lead para a etapa do tipo;
   - cria, muda ou apaga o evento no Google com o Meet;
   - manda os e-mails e limpa `notify_pending`.

   A ordem importa: o e-mail precisa do link do Meet, que só existe depois do Google.
3. **Google idempotente sem coluna de estado**:
   - o id do evento é o próprio id da reunião, sem traços (`googleEventIdFor`);
   - criar devolveu 409 → atualiza (PATCH);
   - o `requestId` do Meet também é o id da reunião;
   - job repetido não duplica evento nem Meet.
4. **`sendUpdates=none`**: o Google não manda convite. Quem avisa a pessoa é o nosso e-mail, com o
   `.ics` (UID = iCalUID do Google, ou `{id}@vendzen` sem Google; SEQUENCE = número de remarcações).
   Assim a pessoa recebe um e-mail só, em português e com os links de remarcar e cancelar. Quem atende
   recebe aviso por e-mail e, sem Google, o `.ics` também.
5. **Google, só a agenda principal**: conecta a conta e usa a agenda `primary` para criar eventos e para
   o "ocupado". Escolher a agenda de destino ou quais agendas contam como ocupado ficou para depois.
   - A tela de conexão fica em **Agenda → Google Agenda** (não em Minha conta), junto do resto.
   - Escopos: `openid`, `email`, `calendar.events` e `calendar.freebusy`. O `state` do OAuth é
     assinado com o `APP_SECRET`, vale 10 minutos e é conferido contra a sessão.
   - Token revogado deixa a conexão em `erro` ("conecte de novo"). A reunião segue sem evento
     (`google_status='erro'`).
6. **Exceções por data em jsonb** (`availability_schedules.overrides`) na mesma linha da semana
   padrão, sem a tabela `availability_overrides`: é pouca coisa por pessoa e se edita de uma vez.
7. **Link de remarcar e cancelar sem coluna**: o token é `bookingManageToken` (HMAC do id com a chave de
   segredos `integrationSecretKeys`, 40 hex). Ele não vence sozinho; quem barra é o status (só `agendada` e no futuro muda). O
   link é `/reuniao/{id}?t=…`, fora de `/agendar/` para não colidir com o slug de uma empresa.
8. **Página pública** `/agendar/{empresa}/{tipo}`:
   - a empresa é resolvida por `withService`, e o resto corre em `withOrg` filtrado por ela;
   - proteções: rate limit por IP (horários 60 e marcações 8 a cada 10 min), campo isca, tempo mínimo
     de 2,5 s e até 3 reuniões futuras por e-mail;
   - na hora de marcar: lock por quem atende e o horário conferido de novo (`isSlotFree`). A
     `exclude` é a última barreira.
   - Freebusy do Google com 4 s de limite; se falhar, valem só as reuniões do Vendzen.
9. **E-mail como módulo do worker** (`apps/worker/src/mail.ts`, nodemailer com `icalEvent`), não como
   pacote comum: só o worker manda e-mail da agenda. O web continua com o dele (o do Supabase Auth).
10. **Permissões**: `calendar.view` (leitor), `calendar.own` (atendente) e `calendar.manage` (gerente).
    Mexer na agenda de outra pessoa exige `calendar.manage`.

## Fica para depois
- Grade semanal na Agenda (na 8a é a lista da semana).
- Logo e cores da empresa na página pública (hoje usa o tema do Vendzen com o nome da empresa).
- Reunião criada pela equipe na tela e os endpoints `/api/v1` de reuniões.
- Tudo da 8b: ferramentas do agente, WhatsApp, gatilhos de automação e linha do tempo.

## Consequências
- Sem `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` a agenda funciona sem Google (sem Meet; o local vem do
  tipo). Quem instala cria o app OAuth uma vez ([operacao.md](../operacao.md), seção 10).
- Trocar a `DATA_ENCRYPTION_KEY` invalida os links de remarcar já enviados, além dos tokens do Google.
- Apagar o evento no Google não mexe na reunião: o Vendzen é a fonte (sincronizar os dois lados está
  fora da fase).
- Reuniões entram na cascata da LGPD e na exportação (`reunioes`).
