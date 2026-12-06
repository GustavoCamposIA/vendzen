# Fase 8d — Agendamento só pelo agente (plano)

Status: **aprovado** pelo dono em 2026-12-06, com a recomendação (remarcar pelo link some e vai para o
WhatsApp). Decisão: [ADR 0040](../adr/0040-agendamento-so-pelo-agente.md). Roteiro:
[fase-8d-verificacao.md](fase-8d-verificacao.md). Base: [ADR 0032](../adr/0032-agenda-propria.md) e
[ADR 0033](../adr/0033-agenda-ia-whatsapp.md).

## O pedido
"Não quero que a pessoa agende sozinha: o agente confirma com ela dia e horário, de acordo com a agenda
disponível, e ele mesmo marca."

## O que já existe (Fase 8b)
- Com um tipo de reunião escolhido em **IA → Agentes → (agente) → Tipo de reunião**, o agente chama
  `ver_horarios` (horários livres do Vendzen + ocupado do Google), oferece 2 ou 3, confirma e chama
  `agendar_reuniao`. A reunião entra na agenda, no Google com o Meet, e a confirmação vai por e-mail e
  WhatsApp.
- O que **sobra** de "agendar sozinho": o mesmo tipo de reunião também tem a página pública
  `/agendar/{empresa}/{tipo}`, e o agente oferece esse link ("se o cliente preferir escolher
  sozinho"). Pausar o tipo fecha a página, mas também tira a agenda do agente.

## Proposta
1. **Opção nova no tipo de reunião: "Página pública de agendamento"** (ligada/desligada), em
   Agenda → Tipos de reunião. Coluna `public_page boolean not null default true` em
   `booking_event_types` (default `true`: nada muda para quem já usa; migration compatível).
   - Desligada: `/agendar/{empresa}/{tipo}` responde "não encontrada" e não aceita marcar; o tipo
     some da lista pública da empresa; o botão "Copiar link" some da tela.
   - O agente continua marcando normalmente (ele depende só de o tipo estar **ativo**).
2. **O agente para de mandar o link** quando a página está desligada (o contexto do turno só leva o
   `pageUrl` com a página ligada).
3. **Confirmação mais firme antes de marcar** (vale sempre): o agente repete dia da semana, data,
   horário e fuso ("quinta, 10/12, às 14h, horário de Brasília") e só chama `agendar_reuniao`
   depois de o cliente dizer que sim. Se o horário escolhido não estiver mais livre, chama
   `ver_horarios` de novo e oferece outros. Texto no contexto do turno e na descrição da
   ferramenta.
4. **Remarcar e cancelar** pelo link do e-mail de confirmação (`/reuniao/{id}`): com a página
   desligada, o link continua servindo para **cancelar**, mas "Remarcar" some e a tela diz "Para
   outro horário, responda no WhatsApp" (remarcar volta para a conversa com o agente).
5. **O agente remarca na conversa** (descoberto ao implementar): até aqui ele só mandava o link de
   remarcar. Ferramenta nova `remarcar_reuniao` (ligada junto com a agenda), com as mesmas travas
   de marcar e a mesma confirmação.

## Decisão para o dono
- **Remarcar pelo link do e-mail** com a página desligada: some e vai para o WhatsApp
  (recomendado, coerente com "só o agente marca") ou continua liberado.

## Entregas
- Migration (coluna + grant de insert/update da coluna), schema. Seed sem mudança: a tabela já tem
  fixtures nos dois tenants e o E2E desliga a página do tipo do seed (e religa no fim).
- Página pública e `/reuniao` respeitando a opção; interruptor no formulário do tipo.
- Contexto do agente sem o link e com a regra de confirmação; teste de unidade do contexto
  (`ia.test.ts`) e do worker (agente marca com a página desligada).
- E2E: página desligada → 404; agente (provedor falso) continua marcando.
- ADR 0040, roteiro `fase-8d-verificacao.md`, CLAUDE.md.
