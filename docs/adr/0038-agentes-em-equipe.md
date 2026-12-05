# ADR 0038 — Agentes em equipe

- Status: aceito (2026-12-05), Fase 11. Plano: [fase-11-plano.md](../fases/fase-11-plano.md). Base:
  [ADR 0018](0018-turno-do-agente-no-worker.md) (turno no worker), [ADR 0013](0013-setores-e-visibilidade-da-conversa.md)
  (troca de responsável com histórico) e [ADR 0031](0031-agente-escreve-como-pessoa.md) (persona e piso da plataforma).

## Contexto
A empresa já podia ter vários agentes, mas cada conversa ficava com um só do começo ao fim, e a única
saída era passar para uma pessoa. A spec (§4.2, §4.4 e §6) prevê passagem para outro agente e
roteamento por intenção. O dono aprovou o plano com quatro recomendações:
1. passagem invisível: o colega responde na hora, apresentando-se em uma frase; o texto de quem passou
   não sai;
2. triagem própria (`ai_routers`), que não conversa com o cliente;
3. consultar um colega por trás fica fora desta fase;
4. no máximo 3 passagens por conversa em 24 h e nada de devolver em 30 min para quem passou; estourou,
   vai para humano.

## Decisão

### 1. Equipe na versão (11a)
- `ai_agent_versions.transfer_agent_ids uuid[]` (até 20), imutável depois de publicada (entra no
  `ai_version_guard`, como as fontes). O trigger `ai_version_team_check` recusa o próprio agente,
  repetidos e agentes de outra empresa. Quem cria rascunho copia a equipe junto com fontes e tipo de
  reunião (`saveDraftVersion`, `setAgentBookingType`, `setAgentKnowledge`, `setAgentTeam`).
- O texto que os colegas leem é o `description` do agente, com o rótulo "O que este agente atende".
- A ferramenta `transferir_para_agente` (`agente` = enum com os nomes, `motivo`, `resumo`) só entra
  quando há colega ativo e publicado (`loadAgentTeam` de `@vendzen/db`, `enabledTools(..., { team })`).
  Colega pausado ou sem versão não aparece.

### 2. Como a passagem acontece
- A ferramenta só anota a passagem no estado do turno. O `complete()`, depois das mesmas checagens de
  sempre (dono atual, mensagem nova, parada do modelo), chama `app.transfer_to_agent` no lugar de
  enviar. O texto do modelo vira o passo `texto_descartado` do trace; a execução termina como
  `transferred` ("Passou para colega").
- `app.transfer_to_agent(org, conversa, de, para, motivo)` (só service role): trava a conversa, confere
  que o dono ainda é `de`, que `para` é ativo e publicado na mesma empresa e que o contato não é
  `force_human`; troca o dono, limpa o silêncio e grava `assignment_events` (agora com `from_agent_id`
  e `to_agent_id`) com o motivo "IA: passou para X: …". Recusou → a conversa vai para humano.
- O turno do colega roda **no mesmo job**: o worker lança `RescheduleError(agora)`, e o `agent.turn`
  (um por conversa, `dedupe_key` `agent.turn:{conversa}`) roda de novo já com o novo dono. Como nada
  foi enviado, as mensagens do cliente continuam pendentes e o colega responde a elas. Isso troca o
  "enfileira o turno" do plano: um job novo bateria no `dedupe_key` do job que está rodando.
- No `prepare()`, a passagem mais recente para este agente depois da última mensagem de saída vira o
  bloco "Você acabou de receber esta conversa de X…" (`arrivalContext`). Se o agente ainda não
  respondeu nada nesta conversa, ele se apresenta em uma frase.
- A passagem fica em `agent_transfers` (org, conversa, de, para, run, motivo, resumo): RLS de leitura
  para quem vê a conversa, gravação só do worker, auditoria e sinal `conversation`.

### 3. Sem pingue-pongue
- `transferGuard` (`@vendzen/core`, `equipe.ts`, puro): no máximo `MAX_TRANSFERS_PER_DAY` (3) passagens
  em 24 h e nada de devolver em `TRANSFER_LOOP_MINUTES` (30) para quem passou. A ferramenta confere
  para avisar o modelo; o `complete()` confere de novo com as linhas do banco (essa vale).
- Estourou → humano com `TRANSFER_LOOP_REASON`, caso em `agent_cases` e o aviso de sempre.

### 4. Na tela
- Ficha do agente → aba **Equipe** (rascunho; colega que não recebe agora aparece com aviso). API
  `PUT /api/v1/ai/agents/:id/team`.
- Linha do tempo: "X (IA) passou para Y (IA)" com o motivo; painel da conversa com a última passagem e
  o resumo; Execuções com a situação nova e os passos "Passou para colega" e "Texto não enviado".

### 5. LGPD
- `app.erase_contact` embrulha `erase_contact_followup` (padrão do 10a) e troca motivo e resumo das
  passagens por "[apagado – LGPD]". Recibo: `passagens_entre_agentes`.

### 6. Triagem por número (11b)
- **`ai_routers`** (nome, `active`/`paused`/`archived`, modelo opcional, instruções até 2.000,
  `fallback_agent_id` obrigatório), **`ai_router_members`** (2 a 20 agentes, FK composta pela org) e
  **`ai_router_decisions`** (resultado `escolheu`/`nao_sabe`/`erro`, escolhido, se ficou com o reserva,
  motivo, certeza, tentativa, run, chamada e custo). Todos os membros leem a triagem; só gerente
  muda; decisões com `ai.runs.view`, gravadas só pelo worker. Formulário por `aiRouterInputSchema`.
- Número: `channel_sessions.default_ai_router_id` com o check `num_nonnulls(agente, triagem) <= 1`.
  Ligar um agente tira a triagem e vice-versa (`setChannelAgent`/`setChannelRouter`, pelo serviço
  depois de a RLS mostrar os dois). Liga-se pela ficha do agente ou pela da triagem.
- Conversa nova (ou resolvida que volta) num número com triagem ativa nasce com o **reserva** como dono
  e a marca `conversations.routing_router_id` (+ `routing_attempts`), que `authenticated` não grava. O
  trigger `conversation_routing_reset` limpa a marca quando a conversa sai da IA ou muda de agente.
- No começo do `agent.turn` (`jobs/agent-routing.ts`), com a marca: ler (conversa travada; triagem
  ativa, membros ativos e publicados, chave, mensagens desde a última saída) → **uma chamada curta**
  fora da transação (`routerPrompt`, `ROUTER_MAX_TOKENS`, sem ferramentas) → aplicar (conversa travada
  de novo; grava `llm_calls` e a decisão). Regras puras em `@vendzen/core` (`triagem.ts`):
  `parseRouterVerdict` (tolera texto em volta; nome fora da lista = inválido) e `routerNextStep`.
  - escolheu outro agente → `app.transfer_to_agent` com o motivo "Triagem: …" e ator `system` (id da
    triagem); o turno segue no mesmo job já com o escolhido;
  - escolheu o próprio reserva → a marca some;
  - não sabe, resposta inválida ou erro → o reserva responde; tenta de novo nas próximas mensagens
    até `ROUTER_MAX_ATTEMPTS` (3), depois a marca some.
  A triagem **nunca deixa o cliente sem resposta**. Orçamento estourado: não decide (o turno do
  reserva para e passa para humano). Já decidiu depois da última mensagem do cliente: não decide de
  novo (o job roda outra vez esperando mídia ou depois de uma passagem).
- Modelo: o da triagem, senão o `mediaModel` do preset (o barato), senão o do reserva. A chamada usa a
  chave e a finalidade `conversa`; o custo entra no orçamento e na execução do turno seguinte
  (`linkRouting`), que ganha o passo "triagem" no trace.
- `return_conversation_to_ai` (mesma assinatura): sem agente escolhido e com triagem ativa no número,
  volta para o reserva com a marca. Arquivar a triagem a tira dos números.
- LGPD: `app.erase_contact` embrulha `erase_contact_passagens` e troca o motivo das decisões
  (recibo `decisoes_da_triagem`).
- Tela **IA → Triagem** (`/ia/triagem`, `ai.manage`, fase 11 no `NAV`): lista, ficha com
  Configuração, Números e Decisões (só o primeiro nome do contato). API `GET/POST /api/v1/ai/routers`,
  `GET/PATCH /api/v1/ai/routers/:id`, `GET /api/v1/ai/routers/:id/decisions`.

## Consequências
- Um agente errado corrige a rota sozinho, sem gente no meio e sem chamada extra: o colega faz o turno
  que o primeiro faria. O turno com passagem custa a chamada de quem passou mais a do colega.
- A triagem custa uma chamada curta por mensagem só até achar o agente (no máximo 3), com o modelo
  barato. Errou o agente? Ele mesmo passa para o colega certo (11a).
- Migrations compatíveis com o código anterior: colunas com default ou nulas, valor de enum só
  adicionado, funções com a mesma assinatura, e o código antigo nunca chama as funções novas nem liga
  triagem a número.
- A ferramenta usa o nome do colega (enum), não o id. A lista sai do banco a cada turno, então
  renomear um colega vale no turno seguinte, sem publicar de novo quem passa.
