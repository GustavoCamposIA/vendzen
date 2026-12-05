# Fase 10 — Avisos para a equipe e follow-up (plano)

- Status: **aprovado pelo dono** (2026-12-05), com as 3 recomendações e a ordem 10a (avisos) → 10b (follow-up). Escolha do dono: "Follow-up e avisos".
- Fonte: spec §4.3 (Follow-ups), §4.6 (notificações) e §5 (ação "notificar equipe"). Pendências que
  isto fecha:
  - "notificar a equipe", que saiu da Fase 5 (ADR 0023);
  - "a IA só responde, não inicia conversa" (ADR 0018);
  - follow-ups da lista "Fora da Fase 4".
- Duas entregas: **10a — Avisos** primeiro, porque o follow-up usa os avisos; depois **10b — Follow-up**.
  Cada uma tem migrations, testes, ADR e roteiro em `docs/fases/`.

## Objetivo
- **Avisos:** a equipe fica sabendo, dentro do Vendzen, do que precisa dela:
  - conversa que chegou para ela;
  - a IA que passou um cliente para humano;
  - tarefa vencendo;
  - reunião marcada;
  - cliente que respondeu a um follow-up.
- **Follow-up:** o lead que parou de responder recebe uma retomada, escrita pela IA ou com texto pronto,
  em passos espaçados. Tudo para assim que ele responde. Hoje esse lead esfria sem ninguém perceber.

---

## 10a — Avisos

### O que aparece
- **Sino na barra do topo** com o número de não lidos. Clicar abre os 20 mais novos:
  - cada um com ícone, frase curta, "há 5 min" e o link para a conversa, o lead, a tarefa ou a
    reunião;
  - clicar marca como lido;
  - também tem "marcar todos como lidos".
- **Tela Avisos** (`/avisos`, no grupo Início da barra lateral): a lista completa, com o filtro
  "só não lidos" e o filtro por tipo.
- **Na hora:** o sino atualiza em tempo real. Com a aba aberta, sai também o aviso do navegador e um
  som curto. A pessoa liga ou desliga o som e o aviso do navegador, e o navegador pede a permissão
  dele uma vez.
- **Minha conta → Avisos:** liga ou desliga cada tipo, por pessoa. Os avisos que vêm de automação não
  desligam, porque o gerente os configurou para chegar.

### Quando chega aviso (tudo por trigger no banco, no mesmo commit)
| Tipo | Para quem | Exemplo |
|---|---|---|
| Conversa atribuída a você (por outra pessoa, pelo rodízio, pela IA ou por automação) | quem recebeu | "Conversa com Maria atribuída a você (rodízio)" |
| A IA passou para humano e ninguém pegou | supervisores do setor; sem supervisor, os gerentes | "A IA passou Maria para humano: pediu desconto" |
| Cliente respondeu ao follow-up (10b) | o responsável pela conversa; sem responsável, o dono do contato | "Maria respondeu ao follow-up Proposta enviada" |
| Tarefa vence em 1 h ou venceu | o responsável pela tarefa | "Ligar para Maria vence às 15:00" |
| Reunião marcada, remarcada ou cancelada com você | quem atende | "Reunião marcada com Maria: qui 10:00 (agente de IA)" |
| Alerta da IA: orçamento ou chave | gerentes e admins | "Orçamento de IA em 80% do mês" |
| Automação pausada por erros | gerentes e admins | "A regra Boas-vindas parou depois de 20 falhas" |
| **Ação de automação "Notificar a equipe"** | pessoa fixa, papel (gerentes), setor, dono do lead ou responsável pela conversa | texto com as variáveis da regra |

- Quem se atribui a si mesmo não recebe aviso. Também não chegam avisos repetidos: um por
  (tipo, assunto) a cada 10 min.
- O aviso de "passou para humano" só sai se a conversa continuar na fila sem responsável 2 minutos
  depois. Quando o rodízio entrega, quem recebe já ganha o aviso de "atribuída".

### Como fica por dentro
- Tabela `notifications`:
  - colunas: `organization_id`, `user_id` (destinatário), `kind`, `title`, `body` (curto), `link_kind`
    + `link_id`, `contact_id` (para a LGPD), `actor_kind`, `read_at`, `created_at`;
  - RLS: cada pessoa vê só os próprios avisos, da empresa em que é membro ativa;
  - `authenticated` não insere nada e só atualiza `read_at` (grant por coluna);
  - quem cria são triggers e o worker (`app.notify(...)`, que respeita as preferências e o
    "não repetir").
- `notification_preferences`: por pessoa e empresa, com um jsonb de tipos desligados e as opções de som
  e de aviso do navegador.
- **Tempo real:** novo sinal `notification` só com os ids (o do aviso e o do destinatário). Hoje a rota
  `/api/realtime` filtra só por empresa. Ela passa a entregar o sinal `notification` apenas ao
  destinatário, e o conteúdo sai do servidor, como em toda tela.
- **Tarefa vencendo:** o job `notification.sweep` roda a cada 5 min, com `dedupe_key` por tarefa e
  prazo. Mudar o prazo gera aviso de novo.
- **Ação nova nas automações:** `notify_team`, com destinatários e texto. O texto aceita as mesmas
  variáveis do WhatsApp, validadas ao salvar. Recibo em `automation_run_steps`, como as outras.
- **Retenção:** o job diário apaga os lidos com mais de 90 dias e os não lidos com mais de 180.
- **LGPD:**
  - aviso com `contact_id` entra na cascata do `app.erase_contact`: o texto vira "[apagado – LGPD]";
  - a tabela entra no teste que varre as colunas;
  - o texto padrão leva só o primeiro nome do contato.
- **API:** `GET /api/v1/notifications` (os do token/usuário), `POST /api/v1/notifications/read` (ids ou
  todos). Token de API sem usuário não tem avisos.

---

## 10b — Follow-up

### O que aparece
- **IA → Follow-ups** (menu novo, só gerente edita): a lista de fluxos com status, quantas pessoas
  estão em cada um e a taxa de resposta.
- **Editar fluxo.** Cada fluxo tem:
  - nome;
  - **quem entra**, um destes:
    - **Silêncio do cliente:** a última mensagem da conversa foi da empresa e o cliente não respondeu
      há X horas. Filtros opcionais: só conversas de um agente de IA, só leads de um funil ou etapa.
      É o caso principal.
    - **Etapa do funil:** o lead entrou na etapa X. Opção "parar se sair da etapa", ligada por
      padrão.
    - **Manual:** só entra quando alguém inscreve, pela conversa ou por uma automação.
  - **até 5 passos.** Cada passo tem:
    - a espera, de 1 h a 30 dias, contada da mensagem anterior;
    - **texto pronto** com variáveis (`{{contato.primeiro_nome}}`…) **ou escrito pela IA**:
      escolhe-se o agente e uma instrução do passo, por exemplo "retome com leveza e pergunte se
      ficou alguma dúvida sobre a proposta";
  - **horário inteligente** (opcional): o passo sai perto da hora do dia em que o contato costuma
    responder, sempre dentro da janela de envio do número;
  - o que fazer **quando o cliente responde**: a conversa volta para quem estava. Se era da IA, a IA
    continua; se tinha atendente, ele recebe o aviso. Sem responsável, entra no rodízio, que já
    existe;
  - o que fazer **quando termina sem resposta**: nada, mover o lead para uma etapa, ou marcar como
    perdido com um motivo;
  - prévia: "Simular com um contato" mostra os textos e as datas sem enviar nada. O passo da IA usa
    o modelo e conta no orçamento, como o Testar do agente.
- **O fluxo nasce pausado** e ativar grava quem revisou, igual às automações. Editar um fluxo ativo
  vale para os próximos passos, e isso fica na auditoria.
- **Na conversa** (painel do contato):
  - "Follow-up: Proposta enviada · passo 2 de 3 · próximo qui 10:00" com o botão **Parar**;
  - o botão **Iniciar follow-up**, que mostra os fluxos manuais e ativos;
  - o atendente vê e inscreve nas conversas que já vê.
- **Na linha do tempo do lead:** "Follow-up iniciado", "passo 2 enviado", "respondeu",
  "terminou sem resposta".
- **Na inbox:** filtro "Em follow-up".
- **Nas automações:**
  - ações **Iniciar follow-up** (fluxo manual) e **Parar follow-up**;
  - gatilhos **Respondeu ao follow-up** e **Follow-up terminou sem resposta**.
- **Execuções da IA e escritório:** o passo escrito pela IA aparece como execução com o selo
  "Follow-up", com custo e trace.

### Regras (valem para todo fluxo)
- **Só para quem já falou com a empresa:** o contato precisa ter mandado ao menos uma mensagem para
  aquele número. É retomada, não prospecção (ver a pergunta 1).
- **Um follow-up por contato por vez.** Um contato que terminou um fluxo só entra de novo nele depois
  de 30 dias.
- **Para sozinho**, com o motivo gravado, quando:
  - o cliente manda qualquer mensagem (o trigger da mensagem recebida, no mesmo commit);
  - pede STOP;
  - o lead é ganho ou perdido;
  - o contato é bloqueado, anonimizado ou marcado "só humano" (este último só nos passos de IA);
  - no fluxo de silêncio, alguém da equipe escreve na conversa (a conversa voltou a andar);
  - o fluxo é pausado ou parado na mão.
- **Envio pelo caminho de sempre:** `queueWhatsappToContact`, com `out/queued`, anti-ban, janela,
  aquecimento e STOP (ADR 0014). Retida = espera, sem perder o passo.
- **Passo da IA = turno de follow-up**, com as mesmas checagens do turno normal:
  - agente ativo com versão publicada, contato autorizado, chave válida e orçamento;
  - guardrails `checkReply` e `before_send_traces`;
  - custo em `llm_calls`.

  O que muda:
  - não há mensagem do cliente para responder;
  - o modelo recebe o histórico, o lead e a instrução do passo;
  - responde em até 2 balões;
  - a única ferramenta é `encerrar_follow_up(motivo)`, para quando a conversa mostra que o cliente
    já disse não ou pediu para esperar.

  Se o guardrail reprovar, o passo não sai e o fluxo para com o motivo e um aviso ao responsável.
  Sem chave ou sem orçamento, o fluxo para e os gerentes recebem aviso. O passo nunca é trocado por
  um texto genérico.

### Como fica por dentro
- Tabelas (todas com `organization_id`, RLS, auditoria por trigger, fixtures nos dois tenants e
  cascata da LGPD):
  - `followup_flows`:
    - nome;
    - `status` (`pausado`, `ativo`, `pausado_por_erro`), `reviewed_by/at`;
    - `entry_kind` (`silencio`, `etapa`, `manual`) e `entry_params` (jsonb validado por Zod);
    - `steps` (jsonb: espera, modo, texto ou agente + instrução);
    - `smart_time`;
    - o que fazer no fim sem resposta.
  - `followup_enrollments`:
    - fluxo, contato, conversa, lead, `status` (`ativo`, `respondeu`, `concluido`, `parado`),
      `current_step`, `next_at` e `stop_reason`;
    - quem inscreveu (`actor_kind`/`actor_id`);
    - **índice único parcial: uma inscrição ativa por contato.**
  - `followup_steps_sent`: o recibo de cada passo, com status (`enviado`, `pulado`, `erro`), motivo,
    `message_id` e `ai_run_id`.
  - `ai_agent_runs.kind`: `turno` (padrão) ou `follow_up`. O `officeState` e Execuções passam a
    mostrar o selo.
- Regras puras em `@vendzen/core` (`follow-up.ts`, com testes):
  - validação do fluxo;
  - `followupDueAt`: a próxima data a partir da espera, da janela de envio, do fuso e da hora em que
    o contato costuma responder;
  - `shouldStop`: os motivos de parada.
- Jobs:
  - `followup.sweep` (a cada 5 min): inscreve quem entrou em silêncio e enfileira os passos vencidos;
  - `followup.step` (`dedupe_key` `followup.step:{inscrição}:{passo}`): confere tudo de novo com a
    inscrição travada, envia ou chama a IA, grava o recibo e agenda o próximo.

  A entrada por etapa e a parada por resposta são triggers, no mesmo commit. **Trigger nunca faz
  HTTP.**
- Permissões novas:
  - `followups.manage` (gerente): fluxos;
  - `followups.enroll` (atendente): inscrever e parar nas conversas que já vê.
- API:
  - `GET /api/v1/followups`;
  - `POST /api/v1/followups/:id/enrollments` (`Idempotency-Key`);
  - `DELETE /api/v1/followup-enrollments/:id`.

---

## Testes
- **Core:** validação, `followupDueAt` (janela, fuso, horário de verão, horário inteligente),
  `shouldStop`, ação `notify_team`.
- **Banco (`test:db`):**
  - isolamento nos dois tenants;
  - aviso visível só ao destinatário, sem insert por `authenticated`;
  - uma inscrição ativa por contato;
  - a mensagem recebida para o follow-up no mesmo commit;
  - cascata da LGPD;
  - grants iguais em produção.
- **Worker:**
  - sweep e passo com texto: retido pela janela e liberado depois, STOP pulando;
  - passo com IA (provedor `fake`): guardrail reprovando e `encerrar_follow_up`;
  - avisos de atribuição e tarefa, `notify_team`.
- **E2E + axe:** sino e tela de avisos com tempo real; criar, ativar e simular um fluxo; iniciar e
  parar o follow-up na conversa. Tudo na org B, sem WhatsApp real.

## Fora desta fase
- **Push com a aba fechada** (PWA com service worker): ver a pergunta 2.
- Aviso por e-mail e resumo diário.
- Menção `@pessoa` nas notas internas.
- O agente marcar sozinho um retorno ("me chama mês que vem").
- Follow-up para contato que nunca escreveu (prospecção) e campanhas: ficam com a fase de campanhas.
- Mensagem de modelo da Meta (janela de 24 h): fica com a Meta Cloud API.

## Riscos
| Risco | Como fica coberto |
|---|---|
| Banimento por mensagem proativa | Só para quem já escreveu, anti-ban e aquecimento de sempre, no máximo 5 passos, uma inscrição por contato e parada no STOP. |
| A IA insistir com quem já disse não | Ferramenta `encerrar_follow_up`, regra da plataforma no prompt do passo e guardrails. Tudo no trace. |
| Aviso demais vira ruído | Preferências por tipo, sem repetição em 10 min, sem aviso de ação própria e espera de 2 min no "passou para humano". |
| Custo de IA | Cada passo conta no orçamento e tem custo por execução. Orçamento estourado para o fluxo e avisa. |
| Mudar o fluxo ativo no meio | Vale para os próximos passos, com auditoria. A inscrição grava o passo em que está. |

## O que preciso de você
1. **Quem pode receber follow-up.** Recomendo **só contatos que já mandaram mensagem** para a empresa:
   é retomada, com menos risco de banimento e base legal clara. A alternativa é qualquer contato com
   telefone, como as automações.
2. **Push com a aba fechada.** Recomendo deixar para depois. Agora vai o sino em tempo real, o som e o
   aviso do navegador com a aba aberta. O push exige instalar como app e chaves novas na VPS.
3. **Resposta a um follow-up de uma conversa da IA.** Recomendo que **volte para a IA**, que continua a
   conversa, com o aviso só se ela passar para humano. A alternativa é sempre ir para uma pessoa.
4. **Aprovar o plano** e a ordem: 10a (avisos) e depois 10b (follow-up).
