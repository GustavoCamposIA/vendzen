# ADR 0016 — Camada de IA própria, SDK oficial da Anthropic e chave por cliente

- Status: aceito (2026-12-03), Fase 4a. Desvia da spec §2 ("Vercel AI SDK com provedores intercambiáveis").

## Contexto
O agente de IA conversa no WhatsApp em nome do cliente e cada resposta tem custo. A spec sugere o Vercel AI SDK, mas o orçamento por organização (ADR 0019) depende de detalhes que variam por provedor: na Anthropic, tokens de cache lidos e gravados, ferramentas com `strict` e o motivo de parada (`refusal`, `max_tokens`). Uma camada genérica esconde parte disso, e é justamente o que vai na conta do cliente. O dono decidiu que **cada cliente cadastra a própria chave** e que o modelo padrão é o **Claude Sonnet 5.5**.

## Decisão
1. **Pacote `@leadify/ai`** com uma interface pequena: `LlmProvider.chat({ model, system, messages, tools, effort, maxTokens })`. Ela devolve o conteúdo e o uso normalizado: entrada, saída, cache lido, cache gravado e `stop_reason`. O adaptador da Anthropic usa o SDK oficial `@anthropic-ai/sdk`. Outros provedores (OpenAI, Google, OpenRouter) entram como adaptadores quando forem pedidos; a OpenAI chega na 4b para embeddings e transcrição.
2. **Provedor falso e determinístico** (`fake`) para testes, E2E e demonstração sem chave. Ele responde por regras simples (pedir humano, informar o nome, pedir orçamento) e devolve uso fixo, para o custo ser testável. Só funciona fora de produção (`NODE_ENV !== 'production'`); em produção a credencial `fake` é recusada.
3. **Credenciais por organização** em `ai_provider_credentials`:
   - a chave fica em `api_key_enc` (AES-256-GCM com a chave de segredos derivada da `DATA_ENCRYPTION_KEY`, a mesma do segredo do webhook);
   - a tela mostra só `key_last4`;
   - `authenticated` não tem SELECT na coluna cifrada; gravar e testar é só por action de admin, que confere a permissão e usa o papel de serviço restrito à organização;
   - não há chave da plataforma: sem credencial válida, o agente não responde e a conversa vai para humano com o motivo.
4. **Finalidades** em `ai_purpose_bindings` (`conversa`, `embedding`, `transcricao`, `leitura_midia`): qual credencial cada parte do sistema usa. Na 4a só `conversa` é usada; o modelo vem da versão do agente.
5. **Detalhes da API atual da Anthropic** que entram no adaptador:
   - prompt fixo primeiro (regras da plataforma + prompt da versão, com `cache_control`) e ferramentas em ordem estável, para o cache funcionar;
   - o que muda a cada turno (data e hora, lead, etapa) vai numa mensagem de sistema no meio da conversa, depois da última mensagem do cliente, e não invalida o cache;
   - raciocínio adaptativo (padrão dos modelos atuais) com `effort` por versão, começando em `low` para conversa;
   - `tool_choice: auto` com `strict: true`, e toda entrada de ferramenta validada com Zod antes de executar (forçar ferramenta dá erro nesses modelos);
   - dentro de um turno, o conteúdo da resposta volta inteiro para a próxima chamada (com os blocos de raciocínio); entre turnos, o histórico é refeito das mensagens do banco, só com texto;
   - `stop_reason: refusal` ou `max_tokens` não envia nada: o turno vai para humano com o motivo.

## Consequências
- Mais código nosso do que com o Vercel AI SDK, em troca de custo exato e de controle sobre cache e recusa.
- Trocar de provedor de conversa é escrever um adaptador, não mexer no turno do agente.
- O cliente paga a própria IA direto ao provedor. A medição (ADR 0019) serve para o teto e a transparência, não para cobrança.
- Mensagens dos clientes vão ao provedor escolhido pelo próprio cliente. Isso precisa constar nos termos de uso (LGPD: o cliente é o controlador; o provedor, um suboperador que ele escolheu).
