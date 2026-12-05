# Fase 10b — Follow-up (verificação)

Plano: [fase-10-plano.md](fase-10-plano.md) · Decisão: [ADR 0036](../adr/0036-follow-up.md).

## O que já foi conferido (automático)

- `packages/core/src/follow-up.test.ts`:
  - validação do fluxo: padrões, parâmetros de cada entrada, até 5 passos, espera mínima do 2º em
    diante, variável desconhecida recusada, passo da IA com agente e instrução;
  - `followupDueAt`: soma da espera, horário inteligente (adia no máximo um dia) e janela de envio;
  - `typicalReplyHour`: a hora em que o contato costuma responder;
  - `followupStopReason`: fluxo, contato, STOP, lead, e "só humano" só no passo da IA.
- `packages/core/src/inbox.test.ts`: os filtros "Só não lidas" e "Em follow-up" aceitam booleano da
  tela e texto da URL/API.
- `packages/db/test/followup.test.ts`:
  - fluxo nasce pausado, só o gerente muda e cada empresa vê só os seus;
  - `start_followup`: quem pede, só fluxo manual, 30 dias, uma inscrição ativa por contato; o job e a
    linha do tempo nascem no commit;
  - `stop_followup`: o atendente para; quem não vê a conversa, não;
  - contato que nunca escreveu não entra;
  - resposta do cliente → "respondeu", aviso para quem atende e linha do tempo;
  - equipe escrevendo para só o fluxo de silêncio; mensagem da automação não para;
  - STOP, lead ganho e fluxo pausado param;
  - varredura do silêncio inscreve quem parou de responder, uma vez por silêncio;
  - entrar na etapa inscreve, sair da etapa para;
  - LGPD: apagar o titular apaga o follow-up e tira o motivo.
- `apps/worker/test/followup.test.ts`:
  - passo de texto com variáveis, espera do próximo, conclusão e "mover o lead";
  - fora da janela de envio o passo espera a próxima abertura;
  - passo da IA: escreve, envia (até 2 balões) e grava a execução com `kind='follow_up'`;
  - `encerrar_follow_up` para sem mandar nada;
  - guardrail reprovado: não envia, para e avisa quem atende;
  - automação: "Iniciar follow-up" inscreve com o ator da automação; "Parar follow-up" para.
- `apps/web/e2e/followup.spec.ts` (Playwright + axe, empresa B):
  - o gerente cria um fluxo manual, simula (datas e texto com dados de exemplo) e ativa;
  - na conversa do Rafael: iniciar, ver "Passo 1 de 1", filtrar "Em follow-up" e parar.

## Roteiro do dono

Use um número de WhatsApp de teste conectado e um segundo celular como "cliente".

1. **Criar.** Em **IA → Follow-ups**, clique em **Novo follow-up**. Escolha a entrada **Silêncio do
   cliente** com 1 hora, dois passos (o 1º de texto com `{{contato.primeiro_nome}}`, o 2º escrito
   pelo agente de IA com uma instrução curta) e "Se ninguém responder: mover o lead para uma etapa".
   Salve: o fluxo aparece **Pausado**.
2. **Simular.** Clique em **Simular**: aparecem as datas de cada passo e o texto com "Marina". Nada é
   enviado.
3. **Ativar.** Clique em **Ativar**. Aparece "Ativado por … em …".
4. **Entrar pelo silêncio.** Do celular "cliente", mande uma mensagem; responda pelo Vendzen e não
   responda mais do celular. Depois de 1 h (mais até 5 min), a conversa entra no fluxo: o painel do
   contato mostra "Follow-up … · Passo 1 de 2 · próximo …" e o filtro **Em follow-up** da caixa de
   entrada mostra a conversa.
5. **Passo de texto.** Na hora prevista, o celular "cliente" recebe o 1º passo com o primeiro nome.
   A linha do tempo do lead mostra "passo 1 enviado".
6. **Resposta.** Responda do celular "cliente". O follow-up para na hora ("Respondeu"); quem atende a
   conversa recebe o aviso "… respondeu ao follow-up …" no sino.
7. **Passo da IA.** Repita sem responder. O 2º passo sai escrito pela IA; em **IA → Execuções** a
   execução aparece com o selo **Follow-up**, com custo.
8. **Fim sem resposta.** Sem responder, 24 h depois do último passo o lead vai para a etapa escolhida
   e a linha do tempo mostra "terminou sem resposta".
9. **Manual e automação.** Crie um fluxo **Manual** e ative. Na conversa, use **Iniciar follow-up**
   e depois **Parar follow-up**. Numa automação, a ação **Iniciar follow-up** mostra só os fluxos
   manuais; o gatilho **Respondeu ao follow-up** dispara quando o cliente responde.
10. **Regras de proteção.** Mande STOP do celular "cliente": o follow-up para e não sai mais nada.
    Tente iniciar de novo o mesmo fluxo para o mesmo contato: aparece o motivo (30 dias ou STOP).
