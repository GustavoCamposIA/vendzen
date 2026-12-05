# Fase 11 — Agentes de IA em equipe (plano)

- Status: **aprovado** pelo dono em 2026-12-05, com as quatro recomendações (passagem invisível,
  triagem própria, consulta por trás fica para depois, 3 passagens em 24 h). Decisão: [ADR 0038](../adr/0038-agentes-em-equipe.md).
- Fonte: spec §4.2 (`ai_routers` + membros e decisões), §4.4 ("transferência para humano, setor ou
  **agente de IA**", "roteamento automático por intenção") e §6 (fluxo "escolhe agente (roteador)").
  Fecha o item "roteadores de intenção (vários agentes por número)" da lista "Fora da Fase 4".
- Duas entregas: **11a — Passagem entre agentes** primeiro, porque a triagem usa a mesma troca de
  agente; depois **11b — Triagem por número**. Cada uma tem migrations, testes e roteiro em
  `docs/fases/`. Uma ADR para as duas (**0038 — Agentes em equipe**).

## Objetivo
Hoje a empresa pode ter vários agentes, mas cada conversa fica com um só, do começo ao fim, e a única
saída é passar para uma pessoa. Depois desta fase:
- **Os agentes passam a conversa entre si.** A recepção percebe que o assunto é boleto e passa para o
  financeiro; vendas percebe que é reclamação e passa para o suporte. O cliente continua na mesma
  conversa e o colega já responde, sabendo o que foi dito.
- **Cada número pode ter uma triagem.** A primeira mensagem do cliente é lida por uma triagem rápida
  e barata, que escolhe o agente certo antes de qualquer resposta. Se não der para saber, o agente
  reserva responde e a triagem tenta de novo na mensagem seguinte.
- **Cada agente continua com o que é dele:** prompt, base de conhecimento, ferramentas, tipo de
  reunião e o setor para onde passa quando precisa de gente. Um agente de vendas passa para o setor
  de vendas; um de suporte, para o suporte.

---

## 11a — Passagem entre agentes

### O que aparece
- **Ficha do agente → campo "O que este agente atende"** (o `description` que já existe, com novo
  rótulo e ajuda). É o texto que os colegas e a triagem leem para decidir. Ex.: "Segunda via de
  boleto, parcelamento, reembolso".
- **Ficha do agente → aba Equipe** (no rascunho, como as fontes e o tipo de reunião): marca para quais
  colegas ele pode passar a conversa. Só aparecem agentes ativos com versão publicada. Publicou, ficou
  fixo na versão.
- **No atendimento:** a linha do tempo da conversa mostra "Júlia (IA) passou para Marcos (IA):
  motivo". A lista mostra "Com a IA (Marcos)". O painel do contato mostra a última passagem com o
  resumo.
- **Execuções:** nova situação "Passou para colega", com o motivo e o resumo no trace. Filtro por ela.

### Como a passagem acontece
1. O agente chama a ferramenta nova **`transferir_para_agente`** com `agente` (o nome de um colega da
   lista dele), `motivo` e `resumo`. A ferramenta só entra quando a versão tem colegas
   (`enabledTools(..., { team })`), como acontece com a agenda.
2. **Passagem invisível** (ver a pergunta 1): o texto que o agente escreveu nesse turno não sai. Fica
   só no trace. A conversa muda de dono e as mensagens do cliente continuam esperando resposta.
3. O turno do colega roda na hora, pela fila de sempre (`agent.turn`, sem espera). No contexto ele
   recebe: "Você acabou de receber esta conversa de Júlia. Motivo: … Resumo: …", mais o histórico
   inteiro. Se o cliente ainda não falou com ele, apresenta-se em uma frase e já responde.
4. Tudo passa pelas mesmas checagens de um turno normal: chave, orçamento, `checkReply`, traces,
   `force_human`, STOP e silêncio.

### Regras
- **Só para quem está na lista da versão**, ativo e publicado. Colega pausado ou sem versão: a
  ferramenta devolve erro ao modelo, que segue atendendo ou passa para humano.
- **Sem pingue-pongue:**
  - no máximo **3 passagens entre agentes por conversa em 24 h** (ver a pergunta 4);
  - voltar a conversa para um agente que já a teve nos últimos 30 min conta como laço.

  Estourou uma das duas: a conversa vai para humano com o motivo "Os agentes passaram a conversa de um
  para o outro demais", e o caso aparece em `agent_cases` e no aviso de sempre. A regra é pura, em
  `@vendzen/core` (`transferGuard`), com teste.
- **Quem trocou fica registrado:** a troca de dono passa pela função do banco `app.transfer_to_agent`,
  que grava `assignment_events` com `actor_kind='ai_agent'` e o motivo "IA: passou para Marcos: …".
  Nada de `update conversations` solto no worker.
- **Pessoa no meio:** se alguém assumiu a conversa durante o turno, a passagem é descartada, como já
  acontece com a resposta.
- O piso da plataforma não muda: perguntado com sinceridade, nenhum agente nega ser assistente virtual
  (ADR 0031). A regra nova em `PLATFORM_RULES`: "Chame `transferir_para_agente` quando o assunto for
  de um colega. Não se despeça: o colega continua a conversa."

### Como fica por dentro
- **Migrations:**
  - `ai_agent_versions.transfer_agent_ids uuid[]`, imutável depois de publicada, com o mesmo trigger
    das fontes. Quem cria rascunho copia o campo junto com as fontes e o tipo de reunião;
  - tabela **`agent_transfers`**: org, conversa, de, para, run, motivo, resumo, criada em. Tem RLS
    para quem vê a conversa, trigger de auditoria, sinal de tempo real `conversation` e fixtures nos
    dois tenants;
  - valor novo `transferred` em `ai_run_status`;
  - `app.transfer_to_agent(org, conversa, de, para, motivo)`: só service role; confere o dono atual,
    grava o evento e enfileira o turno;
  - LGPD: `app.erase_contact` embrulha `erase_contact_followup` (o padrão do 10a) e limpa o
    motivo e o resumo das passagens. Entra no teste que varre as colunas de texto.
- **Worker** (`jobs/agent.ts`): a ferramenta guarda a passagem no estado do turno, e o `complete()`
  troca de dono no lugar de enviar. No `prepare()`, a passagem mais recente vira o bloco de contexto
  do colega.
- **Tela:** aba Equipe e `setAgentTeam` no serviço de IA (`ai.manage`); evento na linha do tempo; filtro
  em Execuções.
- **API:** `transfer_agent_ids` na leitura e na edição do rascunho do agente.

---

## 11b — Triagem por número

### O que aparece
- **IA → Triagem** (`/ia/triagem`, `ai.manage`): lista e ficha de cada triagem, com:
  - nome;
  - agentes que fazem parte, cada um com o "O que este agente atende" à vista;
  - **agente reserva**: atende quando não dá para saber, e quando a triagem falha;
  - modelo, da lista do provedor da chave de conversa, com o mais barato sugerido;
  - instruções extras (opcional, até 2.000 caracteres). Ex.: "Quem fala de implante é vendas";
  - ativa ou pausada;
  - números ligados.
- **Decisões recentes** na ficha (`ai.runs.view`): quando, contato (só o primeiro nome), agente
  escolhido, motivo, se foi para o reserva e o custo.
- **Ficha do agente → Números** e **Canais → Conexões:** cada número tem **um agente padrão ou uma
  triagem**, nunca os dois.

### Como a triagem decide
1. Conversa nova num número com triagem: nasce com a IA, com o reserva como dono e a marca "triagem
   pendente" (`routing_router_id`).
2. No turno (`agent.turn`, com o mesmo debounce), antes de tudo, se há triagem pendente: **uma
   chamada curta** ao modelo da triagem. Ela recebe as mensagens do cliente, a lista "nome — o que
   atende" e as instruções extras, e devolve um JSON com `agente`, `motivo` e `certeza`, validado por
   Zod.
3. O resultado:
   - **escolheu um agente válido:** a conversa passa para ele (`app.transfer_to_agent`, motivo
     "Triagem: …"), a marca some e o turno segue com esse agente, no mesmo job;
   - **"ainda não dá para saber"** (um "oi", por exemplo): o reserva responde e a triagem tenta de
     novo na próxima mensagem, até 3 vezes. Depois disso, fica com o reserva;
   - **erro, sem chave, sem crédito ou JSON inválido:** o reserva responde. A triagem **nunca deixa o
     cliente sem resposta**.
4. A decisão fica em `ai_router_decisions` e no trace da execução (passo "triagem"). O custo entra no
   `llm_calls` e no orçamento, como qualquer chamada. No provedor personalizado o custo é 0, como já
   é hoje.
5. **Devolver para a IA** sem escolher agente (`return_conversation_to_ai`): se o número tem triagem, a
   conversa volta para ela; se não, para o agente padrão, como hoje.

### Como fica por dentro
- **Migrations:**
  - **`ai_routers`**: nome, status, modelo, instruções, reserva;
  - **`ai_router_members`**: triagem × agente, com FK composta pela org;
  - **`ai_router_decisions`**: conversa, triagem, escolhido, motivo, certeza, se foi para o reserva,
    run;
  - `channel_sessions.default_ai_router_id`, com o check `num_nonnulls(default_ai_agent_id,
    default_ai_router_id) <= 1` e grant de update na coluna;
  - `conversations.routing_router_id` e `routing_attempts`, que `authenticated` não pode gravar;
  - nova versão de `return_conversation_to_ai`, com a mesma assinatura, compatível com o código
    anterior;
  - RLS: gerente gerencia triagens; atendente lê o nome da triagem; decisões só com `ai.runs.view`.
    Fixtures nos dois tenants;
  - LGPD: as decisões entram na cascata (o motivo pode citar o cliente).
- **Worker:**
  - `jobs/whatsapp.ts`: `aiAgentFor` passa a devolver também a triagem do número;
  - `jobs/agent.ts`: passo de triagem no começo do turno. A montagem da pergunta e a leitura da
    resposta são puras, em `@vendzen/ai`/`@vendzen/core` (`routerPrompt`, `parseRouterVerdict`),
    com teste.
- **Tela:** `/ia/triagem` (lista, ficha, decisões), entrada no `NAV` e no `nav-icons`, e o seletor
  "agente ou triagem" no número.
- **API:** `GET/POST/PATCH /api/v1/ai/routers` e as decisões em leitura, no envelope de sempre.

---

## Testes
- **Unitários:**
  - `transferGuard`: limite, laço e janela de 24 h;
  - `parseRouterVerdict`: JSON bom, ruim, agente fora da lista, "não sei";
  - `routerPrompt`;
  - `enabledTools` com equipe.
- **Banco (`test:db`):**
  - RLS e isolamento das tabelas novas nos dois tenants;
  - o check "agente ou triagem" no número;
  - versão publicada com `transfer_agent_ids` imutável;
  - `app.transfer_to_agent`: grava o evento e recusa um dono que mudou;
  - `return_conversation_to_ai` com triagem;
  - cascata LGPD nas colunas novas.
- **Worker** (provedor falso):
  - passagem A → B: B responde às mesmas mensagens e o texto de A não sai;
  - colega pausado;
  - pingue-pongue → humano;
  - pessoa assumiu no meio;
  - triagem escolhe, triagem "não sei" três vezes, triagem com erro → reserva;
  - custo da triagem no orçamento.
- **E2E (empresa B, axe):** montar a equipe na ficha do agente, criar uma triagem e ligar num número,
  ver a passagem na linha do tempo de uma conversa de teste.

## Fora desta fase
- **Consultar um colega por trás**, sem o cliente ver (um agente pergunta ao especialista e responde
  ele mesmo). Ver a pergunta 3.
- Gatilhos de automação "passou para colega" e "triagem decidiu".
- Animação da passagem no Escritório dos agentes. Nesta fase a sala só mostra a conversa com o novo
  dono, pelo tempo real de sempre.
- Triagem por horário ou por etiqueta do contato (regras fixas sem IA).
- Relatório de acertos da triagem.

## Riscos
| Risco | Como fica coberto |
|---|---|
| Agentes num laço, passando um para o outro | `transferGuard` (3 em 24 h e nada de voltar em 30 min) → humano, com caso e aviso. |
| Triagem errada manda o cliente para o agente errado | O agente errado pode passar para o colega certo (11a). Decisões à vista com o motivo, para o gerente ajustar o "O que este agente atende". |
| Custo a mais por conversa | A triagem só roda até achar o agente (no máximo 3 vezes), com o modelo barato, e entra no orçamento. A passagem não gasta chamada extra: o colega faz o turno que o primeiro faria. |
| Triagem fora do ar deixa o cliente sem resposta | Qualquer falha vai para o reserva, que responde no mesmo turno. |
| Cliente estranhar a troca de nome | O colega se apresenta em uma frase quando ainda não falou com o cliente. A persona continua livre (ADR 0031). |
| Atualizar quebrar a versão anterior | Colunas novas com default, função antiga com a mesma assinatura e valor de enum só adicionado. O `update.sh` volta imagens, não migrations. |

## O que preciso de você
1. **Como a passagem aparece para o cliente.**
   - **Invisível (recomendo):** o colega já responde, apresentando-se em uma frase. O texto de quem
     passou não sai.
   - **Com despedida:** o primeiro diz "vou te passar para o Marcos, do financeiro" e o colega
     responde em seguida, com uma mensagem a mais.
2. **Triagem.**
   - **Triagem própria, que não conversa (recomendo):** é barata e rápida e escolhe antes da primeira
     resposta.
   - **Só um agente "recepção"** com a passagem do 11a: sem a 11b, mais simples, mas a recepção gasta
     um turno inteiro em toda conversa.
3. **Consultar um colega por trás**, sem o cliente ver.
   - **Fica para depois (recomendo):** o custo de cada turno dobra, e a passagem já resolve a maioria
     dos casos.
   - **Entra agora,** como 11c.
4. **Limite de passagens por conversa.**
   - **3 a cada 24 h (recomendo).**
   - Outro número.
