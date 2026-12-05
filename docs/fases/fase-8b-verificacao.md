# Fase 8b — Agente marca reunião, WhatsApp e automações (verificação)

Plano: [fase-8-plano.md](fase-8-plano.md) · Decisão: [ADR 0033](../adr/0033-agenda-ia-whatsapp.md) ·
Base: [Fase 8a](fase-8a-verificacao.md).

## O que já foi conferido (automático)

- `pnpm typecheck`, `pnpm lint` e `pnpm test`.
- `packages/core`:
  - texto do WhatsApp (confirmação com Meet e remarcar, lembretes, cancelamento);
  - horários para o agente (por dia, com o código ISO);
  - ferramentas só com tipo de reunião, entrada validada (horário ISO, e-mail em minúsculas);
  - link do Vendzen liberado nos guardrails;
  - gatilho filtrado pelo tipo de reunião.
- `packages/db/test/agenda.test.ts` (6 testes novos):
  - lembretes de 1 dia e de 1 hora antes nascem com a reunião;
  - remarcar cria os do novo horário;
  - reunião em menos de 1 hora não tem lembrete;
  - eventos de automação "agendada" e "cancelada" (só com regra ativa);
  - linha do tempo do lead;
  - o tipo na versão do agente: rascunho grava, publicada não muda, outra empresa é recusada;
  - os grants das colunas novas.
- `apps/worker/test/booking.test.ts` (3 testes novos):
  - confirmação no WhatsApp com o link de remarcar;
  - os dois lembretes;
  - lembrete do horário antigo não sai depois de remarcar;
  - tipo com avisos desligados não manda nada (o e-mail continua);
  - STOP bloqueia aviso e lembrete.
- `apps/worker/test/agent.test.ts` (3 testes novos, com o provedor falso):
  - o agente vê os horários e marca no horário escolhido, com o contato da conversa;
  - o e-mail do cliente vai para o contato;
  - `booking.sync` e lembretes na fila;
  - não marca duas do mesmo tipo nem horário fora da agenda;
  - sem tipo na versão, as ferramentas nem aparecem.
- `apps/worker/test/automation.test.ts` continua passando depois de o envio de WhatsApp da automação
  passar a usar o helper comum.

**Não testado de verdade:**
- o agente com um modelo real (o falso só segue comandos fixos);
- o WhatsApp saindo pelo WAHA (os testes param na fila `out/queued`).

Veja o roteiro abaixo.

## Roteiro do dono

Com o Vendzen atualizado e a 8a funcionando (Google conectado, um tipo de reunião ativo):

1. [ ] **Agenda → Tipos de reunião → Editar**: no bloco **WhatsApp** ficam três opções, todas
       ligadas: avisar ao marcar, lembrete 1 dia antes e lembrete 1 hora antes. Salve.
2. [ ] Marque pela página pública usando o **seu WhatsApp** no campo de telefone. Em menos de um
       minuto chega no WhatsApp a confirmação com o dia, o Meet e o link de remarcar. O e-mail chega
       como antes.
3. [ ] Remarque pelo link: chega "mudou para…" no WhatsApp.
4. [ ] **IA → Agentes → (seu agente) → Agenda**: escolha o tipo de reunião e **Salvar no rascunho**.
5. [ ] Na aba **Testar**, escreva "quero marcar uma reunião". O agente oferece horários de verdade
       (os mesmos da página). Peça um: ele responde que marcou, mas no teste nada é gravado.
6. [ ] Publique o rascunho. De outro celular, mande no WhatsApp ligado ao agente "quero marcar uma
       reunião". Escolha um horário da lista:
       - a reunião aparece em **Agenda**, com origem "Agente de IA";
       - o evento com Meet aparece no seu Google Agenda;
       - a confirmação chega no WhatsApp e, se você deu o e-mail, também por e-mail.
7. [ ] Peça outra reunião do mesmo tipo pelo WhatsApp: o agente diz que já existe uma e manda o link
       de remarcar.
8. [ ] **Canais → Automações → Nova regra** com o gatilho **Reunião agendada** (pode filtrar pelo
       tipo) e a ação "Adicionar tag" `reuniao`. Ative e marque mais uma reunião: o contato ganha a tag.
9. [ ] Abra o contato: o card **Reuniões** lista as reuniões dele. No lead, a linha do tempo mostra
       "Reunião marcada: …".
10. [ ] No dia anterior e 1 hora antes da reunião chegam os lembretes no WhatsApp. Se você mandar
        STOP antes, eles não chegam.
