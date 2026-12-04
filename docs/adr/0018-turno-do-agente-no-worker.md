# ADR 0018 — Turno do agente no worker: espera, guardrails e passagem para humano

- Status: aceito (2026-12-03), Fase 4a. Implementa o "turno do agente" da spec §5. A ADR 0017 (embeddings) entra com a 4b.

## Contexto
O agente precisa responder ao cliente do WhatsApp sem atropelar o atendente, sem responder três vezes a quem mandou três mensagens seguidas e sem enviar algo que não devia. Também precisa passar a conversa para um humano de forma auditada. O dono decidiu que o agente é **autônomo desde o início**: responde sozinho, sem aprovação.

## Decisão
1. **Quem a IA atende.**
   - Cada número pode ter um agente padrão (`channel_sessions.default_ai_agent_id`).
   - A conversa nova iniciada pelo contato nesse número nasce com a IA (`assignee_kind='ai_agent'`), em vez de ir para o rodízio.
   - A conversa resolvida que o contato reabre volta para a IA, se não tiver responsável humano.
   - A conversa que foi passada para humano e espera na fila não volta para a IA sozinha.
   - O contato que inicia a conversa num número com agente ganha `ai_authorized_at`. Contato com `force_human` nunca é atendido pela IA.
   - Nesta fase a IA só responde: não inicia conversa.
2. **Espera (debounce).**
   - Mensagem do contato numa conversa da IA → trigger cria o job `agent.turn` com `dedupe_key` por conversa e `run_at = agora + espera` (padrão 8 s, configurável no agente).
   - Cada nova mensagem empurra o horário do job pendente, e o turno responde a todas juntas.
   - Se chegar mensagem com o turno já rodando, o turno descarta a resposta e se reagenda (`RescheduleError`), para responder ao conjunto completo.
3. **O turno reconfere tudo antes de chamar o modelo**, com a conversa travada (`pg_advisory_xact_lock`):
   - a conversa ainda é da IA e não está silenciada (`bot_silenced_until`);
   - o agente está ativo e tem versão publicada;
   - o contato está autorizado, sem `force_human`, sem opt-out, sem bloqueio e sem anonimização;
   - há credencial válida;
   - o orçamento do mês não estourou (ADR 0019).
   Falhou: a execução fica `skipped` ou `budget_blocked` com o motivo e, quando faz sentido, a conversa vai para humano.
4. **Ferramentas** executadas pelo worker com `withOrg` + `actor_kind='ai_agent'` e `actor_id` = agente. Os dados mudados pela IA ficam com o ator certo na auditoria e no `last_change_actor_kind` do lead. Na 4a:
   - `atualizar_contato`: nome, e-mail e campos personalizados permitidos, nunca CPF;
   - `salvar_lead`: cria ou atualiza o lead aberto da conversa, com funil e etapa pelo nome, valor em centavos e observação;
   - `criar_tarefa`: para o dono da carteira;
   - `transferir_para_humano`: com motivo e resumo.
   Mover para uma etapa `requires_human` passa a conversa para humano depois de mover. No máximo 5 voltas de ferramenta por turno.
5. **Guardrails antes de enviar** (funções puras em `@vendzen/core`, cada resultado em `before_send_traces`):
   - resposta vazia;
   - resposta longa demais (no máximo 4 balões de até 1.500 caracteres, um por parágrafo — ADR 0031);
   - CPF ou número de cartão no texto;
   - link fora da lista permitida do agente;
   - termo bloqueado;
   - teto de respostas da IA por conversa por hora (protege contra loop com outro robô).
   Reprovou: nada é enviado e a conversa vai para humano com o motivo.
6. **Enviar** = inserir mensagem `out/queued` com `sent_via='ai_agent'`. Ela segue o mesmo anti-ban e a mesma fila por número da Fase 3b (ADR 0014).
7. **Passagem para humano (handoff).**
   - Atualiza a conversa para a fila do setor do agente (ou o setor atual) com `assignee_kind = null`, preenche `bot_silenced_until` (padrão 24 h, configurável), `last_handoff_at` e `last_handoff_reason`, e abre um `agent_cases` com resumo.
   - O trigger de atribuição grava `assignment_events` com `actor_kind='ai_agent'` e o motivo, e o rodízio distribui.
   - Gatilhos:
     - o cliente pediu humano (ferramenta, com a checagem de palavras como rede de segurança);
     - fora de escopo ou cliente irritado (o modelo decide pela ferramenta; sentimento por mensagem é da Fase 6);
     - etapa `requires_human`;
     - orçamento estourado;
     - guardrail reprovado;
     - recusa do modelo;
     - falha repetida do provedor ou chave inválida.
8. **Humano entra, a IA sai.**
   - Atendente que responde numa conversa da IA, pelo Vendzen ou pelo celular, assume a conversa (trigger): pelo Vendzen vai para ele; pelo celular vai para a fila.
   - **Assumir** e **Devolver para a IA** são RPCs (`public.take_over_conversation`, `public.return_conversation_to_ai`) que validam e deixam o motivo no histórico.
   - O atendente agora vê as conversas da IA do setor dele, para acompanhar e assumir (ajuste em `app.conversation_visible_v2`).

## Consequências
- A resposta da IA leva a espera (8 s) mais o tempo do modelo e do anti-ban. É o preço de responder ao conjunto e não a cada mensagem.
- Uma resposta descartada porque o cliente escreveu de novo custa uma chamada a mais. O trace mostra isso.
- Toda decisão da IA tem rastro: execução, chamadas, passos, guardrails, eventos de atribuição e caso.
