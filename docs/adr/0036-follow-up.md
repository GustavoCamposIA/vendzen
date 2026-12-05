# ADR 0036 — Follow-up

- Status: aceito (2026-12-05), Fase 10b. Plano: [fase-10-plano.md](../fases/fase-10-plano.md). Base: [ADR 0014](0014-anti-ban-stop-e-rate-limit-no-postgres.md) (anti-ban e STOP), [ADR 0018](0018-turno-do-agente-no-worker.md) (turno da IA), [ADR 0023](0023-motor-de-automacoes.md) (automações) e [ADR 0035](0035-avisos.md) (avisos).

## Contexto
Muita venda se perde porque ninguém volta a falar com o cliente que parou de responder. A equipe
lembrava na mão, quando lembrava. As automações (Fase 5) mandam uma mensagem por evento, mas não
sabem "parar quando o cliente responde" nem esperar dias entre uma mensagem e outra. O dono escolheu
"Follow-up e avisos" e aprovou o plano com três recomendações:
1. só para quem já falou com a empresa (retomada, não prospecção);
2. push com a aba fechada fica para depois;
3. a resposta a um follow-up numa conversa da IA volta para a IA; o aviso só sai se a IA passar
   para humano.

## Decisão

### 1. Fluxos
- `followup_flows`: nome, `status` (`pausado`, `ativo`, `pausado_por_erro`), `entry_kind` +
  `entry_params`, até 5 `steps`, `smart_time` e `end_action`. Validação **só** por
  `followupFlowSchema` (`@vendzen/core`, `follow-up.ts`).
- Entradas:
  - `silencio`: a conversa ficou X h sem resposta do cliente depois de uma mensagem da empresa.
    Filtros opcionais: agente de IA, funil, etapa. Quem inscreve é o `app.followup_sweep()` (job
    `followup.sweep`, a cada 5 min, junto com o `automation.sweep`).
  - `etapa`: o lead entrou na etapa (trigger no mesmo commit). "Parar se sair da etapa" vem ligado.
  - `manual`: pela conversa (RPC `start_followup`) ou pela ação de automação "Iniciar follow-up".
- Passos: texto com variáveis (`templatedTextSchema`, o mesmo das automações) **ou** escrito pela IA
  (agente + instrução). Espera em horas: o 1º passo aceita 0 (sai na entrada), do 2º em diante de
  1 h a 30 dias, contada do envio anterior.
- Nasce pausado (RLS). Ativar grava `reviewed_by/at` e zera as falhas; pausar para todas as
  inscrições em andamento (trigger). Editar um ativo vale para os próximos passos; a auditoria guarda
  o antes e o depois.
- Gerente (`followups.manage`) cria e muda; atendente (`followups.enroll`) lê os fluxos, inscreve e
  para nas conversas que já vê.

### 2. Quem entra
- Só por `app.followup_enroll`, que confere `app.followup_block_reason`:
  - fluxo ativo;
  - a conversa já recebeu mensagem do cliente (`last_inbound_at`);
  - contato não anonimizado nem bloqueado, sem STOP;
  - nenhuma inscrição ativa do contato (índice único parcial: um follow-up por contato por vez);
  - não passou pelo mesmo fluxo nos últimos 30 dias.
- `start_followup` (security definer) devolve o motivo com `hint = 'followup_blocked'` → 409 com a
  frase pronta.

### 3. Quando para
Tudo por trigger, no mesmo commit, com o motivo em `stop_reason`:
- mensagem do cliente → `respondeu` (+ aviso, evento `followup.replied`);
- mensagem da equipe (`sent_via='user'`) → para só os fluxos de silêncio;
- STOP, contato bloqueado ou anonimizado, lead ganho ou perdido → `parado`;
- lead saiu da etapa (fluxo de etapa com `stop_on_leave`) → `parado`;
- fluxo saiu de `ativo` → `parado`;
- na mão (`stop_followup`, automação "Parar follow-up").

O worker confere de novo antes de cada passo (`followupStopReason`): o "só humano" do contato vale só
para passo de IA.

### 4. Envio
- Job `followup.step` (`dedupe_key` `followup.step:{inscrição}:{passo}`), criado pelo trigger da
  inscrição quando nasce e quando o passo avança. Trava a inscrição, calcula a data com
  `followupDueAt` (espera, fuso, janela de envio do número e, com `smart_time`, a hora em que o
  contato mais responde, adiando no máximo 24 h) e, se ainda não é hora, grava `next_at` e reagenda.
- Texto: `renderTemplate` + `queueWhatsappToContact` (`out/queued`, `sent_via='automation'`; anti-ban,
  janela, aquecimento e STOP valem).
- Recibo de cada passo em `followup_steps_sent` (`enviado`, `pulado`, `erro`), com `message_id` ou
  `ai_run_id`.
- 24 h depois do último passo sem resposta → `concluido` + `end_action` (nada, mover etapa ou perder
  com motivo) + evento `followup.finished`.
- 10 falhas seguidas → `pausado_por_erro` e aviso aos gerentes.

### 5. Passo escrito pela IA
- Uma execução em `ai_agent_runs` com `kind='follow_up'` (coluna nova, padrão `turno`): mesma chave,
  orçamento, `llm_calls`, guardrails (`checkReply`) e `before_send_traces` do turno normal.
- O que muda: o prompt é `[PLATFORM_RULES, instruções da empresa, FOLLOWUP_TURN_RULES]`, a última
  mensagem é uma nota `[Vendzen — não é mensagem do cliente]` com a instrução do passo
  (`followupTurnNote`), a resposta sai em até 2 balões e a única ferramenta é
  `encerrar_follow_up(motivo)`.
- Guardrail reprovou → o passo não sai, a inscrição para e o responsável recebe aviso. Sem chave ou
  sem orçamento → para e os gerentes recebem aviso. Nunca há texto genérico no lugar.

### 6. Resposta e avisos
- A conversa não muda de dono por causa do follow-up: continua com quem estava. Numa conversa da IA,
  a IA responde ao cliente como sempre (recomendação 3); o aviso só sai se ela passar para humano.
- Com atendente, ele recebe o aviso "X respondeu ao follow-up …" (tipo `followup`, link para a
  conversa). Sem responsável, vai para o dono do contato.

### 7. Telas, API e automações
- **IA → Follow-ups** (`/ia/follow-ups`): lista com em andamento e taxa de resposta de 30 dias, editor,
  simulação e as 50 inscrições recentes. Painel da conversa com o andamento, **Parar** e **Iniciar
  follow-up** (fluxos manuais ativos). Filtro **Em follow-up** na caixa de entrada. Linha do tempo do
  lead (`followup_started|step_sent|replied|finished|stopped`). Selo "Follow-up" nas Execuções.
- Tempo real: sinal `followup` (fluxos) e `conversation` (inscrições), só com ids.
- API: `GET /api/v1/followups`, `POST /api/v1/followups/:id/enrollments` (`Idempotency-Key`),
  `DELETE /api/v1/followup-enrollments/:id`.
- Automações: ações `followup_start` (só fluxo manual; bloqueado = passo `pulada` com o motivo) e
  `followup_stop`; gatilhos `followup.replied` e `followup.finished` (filtro por fluxo).

### 8. LGPD
`app.erase_contact` ganhou mais um invólucro (follow-ups → avisos → agenda → base): apaga as
inscrições do contato e os recibos, e o motivo das atividades do lead fica na chave `note` (que a
cascata já limpa). O recibo ganha `follow_ups`.

## Desvios do plano
- **Simulação sem contato e sem IA.** O plano falava em "Simular com um contato" e em chamar o modelo
  no passo da IA. A simulação usa dados de exemplo (Marina Souza), mostra as datas a partir de agora
  com a janela do primeiro número e, no passo da IA, a instrução. Motivo: simular não gasta orçamento
  nem lê conversa de cliente; o texto da IA depende da conversa e só existe na hora.
- **1º passo pode esperar 0 h.** O plano dizia de 1 h a 30 dias. No silêncio e na etapa a espera já
  está na entrada; o 0 deixa o primeiro passo sair na hora. Do 2º passo em diante o mínimo é 1 h.
- **`shouldStop` virou `followupStopReason`**, que devolve a frase do motivo (null = segue).
- **Escritório sem selo.** O passo da IA aparece no Escritório como trabalho normal do agente; o selo
  "Follow-up" fica em Execuções.
- **Sem toast ao iniciar/parar no painel da conversa.** O painel troca o formulário pelo andamento (e
  vice-versa), e essa troca é a confirmação.

## Consequências
- Mais um job de varredura a cada 5 min (barato: índice parcial dos fluxos ativos).
- O worker é o único que envia; o banco é o único que inscreve sozinho e para. Nenhuma rota faz
  processamento.
- Mudar as regras de entrada exige mexer em `app.followup_block_reason` e no core juntos.
- Push com a aba fechada e follow-up para quem nunca falou com a empresa continuam fora (exigiriam
  ADR nova).
