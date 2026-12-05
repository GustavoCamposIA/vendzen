# Fase 10a — Avisos para a equipe (verificação)

Plano: [fase-10-plano.md](fase-10-plano.md) · Decisão: [ADR 0035](../adr/0035-avisos.md).

## O que já foi conferido (automático)

- `packages/core/src/avisos.test.ts`:
  - o link de cada tipo;
  - o número do sino (até "99+");
  - o aviso de automação não se desliga;
  - a ação `notify_team` exige pessoa, papel ou setor conforme o destino e confere as variáveis do texto.
- `packages/db/test/avisos.test.ts`:
  - cada pessoa lê só os próprios avisos e só muda `read_at`. Não insere, e o `app.notify` é negado
    para `authenticated`;
  - preferências: cada pessoa só lê e grava as próprias;
  - `app.notify`: tipo desligado, aviso forçado, "não repetir" em 10 min e `dedupe_key`;
  - atribuição (quem se atribui não recebe), reunião, alerta da IA e regra pausada por erros;
  - tarefa vencendo e vencida (o prazo novo avisa de novo);
  - "passou para humano": o job nasce no commit e avisa os gerentes (conversa sem setor com
    supervisor) só se ninguém pegou;
  - LGPD: o texto vira "[apagado – LGPD]" e entra no recibo;
  - retenção de 90 e 180 dias.
- `apps/worker/test/automation.test.ts`: a ação "Notificar a equipe" entrega aos gerentes com o texto
  e o link, e o passo é pulado quando o destino não tem ninguém (contato sem dono).
- `apps/web/e2e/avisos.spec.ts` (Playwright + axe, empresa B):
  - aviso novo muda o sino ao vivo;
  - abrir o aviso leva à conversa e zera o sino;
  - a tela Avisos com o filtro "não lidos" e "marcar todos";
  - preferências: tipo desligado deixa de chegar.
- No navegador:
  - o editor de automação mostra a ação nova com os campos certos para cada destino (pessoa, papel,
    setor);
  - telas sem erro no console.

## Roteiro do dono

Use duas pessoas da mesma empresa: um gerente e um atendente, em navegadores diferentes (ou uma aba
anônima).

1. **Sino.** Como gerente, abra o **Inbox** e atribua uma conversa ao atendente. Na tela do atendente,
   o sino ganha "1" na hora, sem recarregar, e toca um som curto. Clique no sino e no aviso: abre a
   conversa e o número some.
2. **Tela Avisos.** No menu **Início → Avisos**, a lista mostra o aviso como lido. Teste o filtro
   "Não lidos" e o filtro por tipo.
3. **Tarefa.** Crie uma tarefa para o atendente que vence daqui a 30 min. Em até 1 min chega
   "Tarefa vence às …". Quando passar do prazo, chega "Tarefa vencida".
4. **Reunião.** Marque uma reunião para o atendente pela página pública de agendamento. Chega
   "Reunião marcada com …". Remarcar e cancelar também avisam.
5. **IA passou para humano.** Numa conversa com o agente de IA, peça para falar com uma pessoa. Se
   ninguém pegar em 2 minutos, o supervisor do setor recebe o aviso. Sem supervisor, recebem os
   gerentes.
6. **Preferências.** No menu da sua foto, **Meus avisos**:
   - desligue "Tarefa vencendo ou vencida" e salve: a próxima tarefa não avisa mais;
   - ligue "Mostrar o aviso do navegador", clique em **Permitir avisos neste navegador** e aceite.
     Com o Vendzen em outra aba, o aviso aparece no canto da tela.
7. **Automação.** Em **Canais → Automações**, crie uma regra com a ação **Notificar a equipe** (por
   exemplo: "Lead criado" → gerentes, com o título "Novo lead: {{contato.primeiro_nome}}"), ative-a
   e crie um lead. Todos os gerentes recebem o aviso, mesmo quem desligou algum tipo.
8. **Empresas separadas.** Quem é membro de duas empresas vê no sino só os avisos da empresa aberta.
