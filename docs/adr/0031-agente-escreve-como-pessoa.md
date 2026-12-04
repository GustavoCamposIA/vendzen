# ADR 0031 — O agente escreve como uma pessoa no WhatsApp

- Status: aceita (2026-12-04)
- Atualiza: [ADR 0018](0018-turno-do-agente-no-worker.md) §5 (tamanho da resposta e respostas por hora)

## Contexto
No primeiro uso real, o dono viu o agente mandar respostas longas num balão só, indo direto ao ponto
sem conversar, e se apresentar como "assistente virtual" mesmo com um nome e cargo nas instruções. As
regras fixas da plataforma pediam "no máximo dois parágrafos" e obrigavam a dizer que era assistente
virtual sempre que perguntassem. O escritório (Fase 7) também contava cada `salvar_lead` como lead,
e o agente atualiza o mesmo lead várias vezes na conversa.

## Decisão
- **Balões.** Cada parágrafo (separado por linha em branco) vira um balão do WhatsApp, até 4
  (o prompt pede no máximo 3). Parágrafos demais juntam os vizinhos mais curtos; parágrafo acima de
  1.500 caracteres corta na última frase que cabe. Os balões saem pela fila normal, com o intervalo
  do anti-ban entre eles.
- **Respostas por hora** contam turnos que enviaram algo (`ai_agent_runs` com `reply_message_ids`),
  não mensagens: três balões são uma resposta.
- **Persona.** O agente usa o nome e o papel das instruções da empresa e não precisa anunciar que é
  assistente virtual. Se o cliente perguntar com sinceridade se fala com uma pessoa ou um robô, ele
  não nega: diz que é assistente virtual da equipe e oferece chamar uma pessoa. Nunca afirma ser
  humano. Esse piso fica nas regras da plataforma, que a empresa não sobrescreve.
- **Texto do turno = tudo o que o modelo escreveu**, em ordem, inclusive antes de chamar uma
  ferramenta. Antes ia só o texto da última volta: o modelo respondia ("aqui está o link…"), chamava
  `salvar_lead` e o cliente recebia só o comentário final ("registrei o resumo…"). As regras fixas
  pedem para escrever a resposta uma vez só e nunca comentar com o cliente que registrou algo.
- **Escritório:** "Leads criados" = leads criados hoje pelo agente (`source_meta.via = 'ai_agent'`).

## Consequências
- Sem migration. Muda só o prompt fixo (`PLATFORM_RULES`), `splitBubbles` e duas consultas.
- O texto fixo mudou: o cache do prompt recomeça uma vez em cada empresa.
- Instruções antigas que pediam "uma mensagem só" continuam valendo (um parágrafo = um balão).
