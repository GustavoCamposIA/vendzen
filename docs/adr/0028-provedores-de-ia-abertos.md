# ADR 0028 — Provedores de IA abertos

- Status: aceito (2026-12-03), Fase 6. Revê a [0016](0016-camada-de-ia-propria-e-chave-por-cliente.md)
  ("a OpenAI nunca conversa"), a [0017](0017-base-de-conhecimento-e-midia.md) e a
  [0020](0020-aisa-provedor-compativel.md).
- Plano: [fase-6-plano.md](../fases/fase-6-plano.md).

## Contexto
A conversa do agente só funcionava com chave da Anthropic ou do AIsa. Quem instala o Vendzen quer usar
a chave que já tem: OpenAI, Gemini, OpenRouter ou um serviço próprio compatível. Quase todos falam um de
dois protocolos: a API de mensagens da Anthropic ou o Chat Completions da OpenAI.

## Decisão
1. **Dois protocolos na camada de IA** (`@vendzen/ai`):
   - *Messages* (SDK da Anthropic): Anthropic, AIsa e personalizado "compatível com Anthropic";
   - *Chat Completions* (SDK da OpenAI): OpenAI, Gemini (endpoint compatível do Google), OpenRouter,
     DeepSeek, Groq, Mistral, xAI e personalizado "compatível com OpenAI".

   O adaptador traduz o formato interno (`AiBlock`, ferramentas, imagem, fim da resposta, uso de tokens)
   nos dois sentidos. O resto do código não sabe qual protocolo está em uso.
2. **Presets com capacidades.** Cada preset diz o endereço, o protocolo e o que aceita: ferramenta
   `strict`, `reasoning_effort`, `max_completion_tokens` ou `max_tokens`, imagem e PDF. O personalizado
   usa o mínimo (sem strict, sem esforço, `max_tokens`, imagem sim, PDF não).
3. **Banco.** O enum `ai_provider` ganha `gemini` e `custom`. Os intermediários (OpenRouter etc.) e o
   personalizado são `custom`, com `preset`, `base_url` (só `https`) e `api_protocol`. Esses campos só
   valem em `custom`. O worker grava em `model_ids` a lista de modelos que o provedor devolve.
4. **Endereço do personalizado nunca interno.** O endereço é conferido ao salvar e a cada chamada: só
   `https`, DNS resolvido e recusado se cair em IP privado, local ou reservado, sem seguir
   redirecionamento, com limite de tempo. A guarda fica em `@vendzen/ai` (`safe-net.ts`: `guardedFetch`
   entra como `fetch` dos SDKs e `assertPublicEndpoint` confere ao salvar), então vale igual no worker
   e na tela ("testar agente").
5. **Custo.** `ai_pricing` ganha OpenAI e Gemini (preços oficiais de 2026-12-03). O `custom` não tem preço:
   o gasto fica "não medido" e não entra no orçamento (ADR 0019). A tela de orçamento avisa.
6. **Modelos.** Catálogo por provedor em `@vendzen/core` (`ia-provedores.ts`) com um padrão para cada um,
   mais "outro modelo". Intermediários e personalizado não têm catálogo: a lista é a que o provedor
   devolve ao conferir a chave (`model_ids`).
   A validação do modelo do agente vira texto livre (1–100). Leitura de mídia usa o modelo com visão
   mais barato do provedor; no personalizado, o modelo da conversa.
7. **Erros iguais.** Os dois adaptadores classificam no mesmo `ProviderError` (`auth`, `billing`,
   `rate_limit`, `overloaded`, `bad_request`, `network`, `other`), com o nome do provedor na mensagem.
8. **Fora**: embeddings e transcrição continuam só pela OpenAI (o tamanho do vetor está no banco);
   endereço interno (Ollama local); preço manual do personalizado; provedor por agente.

## Consequências
- A mesma chave da OpenAI pode servir para conversa e embeddings ao mesmo tempo. Ao salvar, ela só
  assume a conversa se a empresa ainda não tiver outra chave de conversa ("Usar na conversa" troca).
- Compatíveis com a OpenAI variam: um modelo que não sabe usar ferramentas faz o turno falhar e a
  conversa passa para humano com alerta. Os guardrails (`checkReply`) valem para todos.
- Com intermediário ou personalizado, as conversas passam por mais um operador de dados. Para a LGPD, a
  empresa precisa aceitar isso; a tela avisa, como já fazia com o AIsa.
- Sem custo medido no personalizado, o limite de gasto mensal não protege a empresa: o controle fica no
  painel do provedor.
- O endpoint compatível do Gemini é beta pelo próprio Google. Se quebrar, vira um adaptador próprio.
