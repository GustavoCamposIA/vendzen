# Fase 6 — IA com qualquer provedor (plano)

- Status: **aprovado** (2026-12-03) e implementado. Roteiro: [fase-6-verificacao.md](fase-6-verificacao.md).
- ADR: [**0028 — Provedores de IA abertos**](../adr/0028-provedores-de-ia-abertos.md). Revê a 0016 ("a OpenAI nunca conversa"), a 0017 e
  a 0020.
- Decisões do dono (2026-12-03):
  - provedor personalizado **nunca** em endereço interno (sem Ollama local);
  - provedor personalizado **fica fora do controle de gasto**;
  - embeddings e transcrição continuam **só pela OpenAI** nesta fase;
  - modelo do agente por **lista do provedor + "outro modelo"**.

## Objetivo
Hoje a conversa só funciona com chave da Anthropic ou do AIsa. Depois desta fase, a empresa cadastra a
chave de qualquer provedor que dê acesso aos modelos por API. Há dois grupos:
- **prontos**: Anthropic, OpenAI, Google Gemini, AIsa, OpenRouter, DeepSeek, Groq, Mistral e xAI;
- **personalizado**: qualquer serviço compatível com a API da OpenAI ou da Anthropic, informando o
  endereço.

Isso vale para a **conversa** do agente e para a **leitura de imagem/PDF** do cliente.

## Como funciona por dentro
A camada de IA (`packages/ai`) passa a ter **dois protocolos**. Cada provedor é um "preset" que diz
qual protocolo usa, o endereço e o que o modelo suporta.

| Provedor | Protocolo | Endereço | Observação |
|---|---|---|---|
| Anthropic | Messages (Anthropic) | api.anthropic.com | como hoje |
| AIsa | Messages (Anthropic) | api.aisa.one | como hoje (ADR 0020) |
| OpenAI | Chat Completions (OpenAI) | api.openai.com/v1 | a mesma chave pode servir para conversa e para embeddings |
| Google Gemini | Chat Completions (OpenAI) | endpoint compatível do Google | confirmar ferramentas e imagens no início da implementação |
| OpenRouter, DeepSeek, Groq, Mistral, xAI | Chat Completions (OpenAI) | endereço de cada um | o endereço já vem preenchido |
| Personalizado | qualquer um dos dois | `https://…` informado pela empresa | capacidades conservadoras |

1. **Adaptador novo de Chat Completions**, com o SDK oficial da OpenAI, que já é dependência. Ele
   traduz:
   - o prompt fixo e o contexto do turno para mensagens `system`;
   - as ferramentas para `tools`/`tool_calls`, e o resultado delas para mensagens `tool`;
   - imagem para `image_url` em base64; PDF só onde o provedor aceita (OpenAI). Nos outros, o PDF fica
     "não lido", como acontece hoje com formato desconhecido;
   - o fim da resposta: `length` → limite de tokens (passa para humano); `content_filter` → recusa
     (passa para humano);
   - o uso de tokens, com o cache quando o provedor informa.
2. **Capacidades por preset.** Cada preset diz:
   - se aceita ferramenta `strict`;
   - se aceita `reasoning_effort` (o "esforço" do agente);
   - se usa `max_completion_tokens` ou `max_tokens`;
   - se lê imagem e se lê PDF.

   O personalizado usa o mínimo: sem strict, sem esforço, `max_tokens`. Se o modelo não souber usar
   ferramentas, o turno falha, a conversa passa para humano e um alerta explica o motivo.
3. **Erros iguais para todos.** Os mesmos tipos de hoje: chave recusada, sem crédito, limite de uso,
   instável e pedido recusado. Falta de crédito continua sem nova tentativa: passa para humano e alerta.
4. **Conferir a chave ao salvar** (job `ai.credential_check`):
   - lista os modelos do provedor, sem custo;
   - nos prontos, faz uma chamada mínima ao modelo mais barato;
   - no personalizado, guarda a lista de modelos que o provedor devolver, para a tela do agente.
5. **Segurança do endereço personalizado.** Só `https`, só endereço público, conferido ao salvar e **a
   cada chamada**:
   - o DNS é resolvido e recusado se cair em IP privado, local ou de nuvem interna;
   - sem seguir redirecionamento;
   - com limite de tempo.

   A guarda sai do worker para um módulo compartilhado, porque a tela também chama o provedor no
   "testar agente". A chave nunca vai para o log.

## Modelos e custo
- **Catálogo por provedor** em `@vendzen/core`: os principais modelos de Anthropic/AIsa, OpenAI e
  Gemini, e um padrão para cada um. A tela do agente mostra a lista do provedor da chave em uso e um
  campo **"outro modelo"**. No personalizado, a lista vem do próprio provedor (passo 4).
- A validação do modelo deixa de ser uma lista fechada e passa a ser um texto de até 100 caracteres.
- **Leitura de mídia**: hoje o padrão é o Haiku. Passa a ser o modelo mais barato com visão de cada
  provedor pronto; no personalizado, o modelo da conversa.
- **Preços**: `ai_pricing` ganha os modelos de OpenAI e Gemini, com valores tirados das páginas
  oficiais na implementação. O **personalizado não entra no orçamento**: o gasto aparece como
  "não medido" e a tela de orçamento avisa que esse provedor não é contado.
- **Trocar de provedor com o agente publicado**: se o modelo da versão não for do provedor novo, a
  tela do agente avisa e pede uma versão nova com outro modelo. Se mesmo assim o turno rodar, o erro
  passa para humano, como hoje.

## Banco (2 migrations, compatíveis com o código anterior)
1. Valores novos no enum `ai_provider`: `gemini` e `custom`. Ficam numa migration própria, porque o
   valor não pode ser usado na mesma transação em que é criado.
2. Em `ai_provider_credentials`:
   - `preset` (texto: `openrouter`, `deepseek`… ou `outro`);
   - `base_url`, que só é aceito em `custom` e só com `https`;
   - `api_protocol` (`openai` | `anthropic`, só em `custom`);
   - `model_ids text[]`, gravado só pelo worker.

   Grants:
   - `select` das quatro colunas para `authenticated`;
   - `insert` de `preset`, `base_url` e `api_protocol`;
   - `api_key_enc` continua sem grant de leitura.
3. Preços novos em `ai_pricing`.

## Tela (Configurações → IA)
- Um único "Provedor", com os prontos e duas opções de personalizado: "compatível com OpenAI" e
  "compatível com Anthropic". O endereço aparece só no personalizado.
- Uma chave da OpenAI pode ficar em uso na conversa **e** nos embeddings ao mesmo tempo.
- Os textos deixam de dizer "Anthropic ou AIsa" (Configurações, Agentes, Uso).
- Nada muda para quem já tem chave cadastrada.

## Documentação
- ADR 0028.
- `CLAUDE.md`, seção "Agente de IA".
- README: "a chave da IA é da própria empresa: Anthropic, OpenAI, Gemini…".
- Skills `instalar-vendzen` e `operar-vendzen`: falam de "chave de IA" sem citar o AIsa.

## Testes
- **Unitários do adaptador novo** com `fetch` simulado:
  - tradução de ida e volta das mensagens, ferramentas e imagem;
  - fim por limite, recusa e erros;
  - capacidades por preset.
- **Guarda de rede**:
  - recusa `http`, IP privado, `localhost` e nome que resolve para IP interno;
  - recusa redirecionamento.
- **Banco**: grants das colunas novas; `base_url` recusado fora de `custom` e sem `https`.
- **Worker**: turno com provedor de protocolo OpenAI (servidor simulado no teste, liberado só no
  ambiente de teste), custo zero e "não medido" no personalizado.
- **E2E**: salvar chave personalizada; endereço interno recusado com mensagem clara; lista de modelos
  na tela do agente. As chamadas usam o provedor falso, sem chave real.
- Roteiro manual `docs/fases/fase-6-verificacao.md`: o dono testa com uma chave real de OpenAI ou
  Gemini.

## Fora desta fase
- Embeddings e transcrição por outros provedores (mudam o tamanho do vetor no banco).
- Endereço interno (Ollama na VPS ou na rede local).
- Preço manual para o personalizado.
- Escolher o provedor por agente: continua uma chave de conversa em uso por empresa.

## Riscos
- **Compatíveis com a OpenAI variam muito**: alguns ignoram ferramentas ou recusam parâmetros. As
  capacidades por preset e o modo conservador do personalizado reduzem isso, mas um modelo fraco pode
  responder pior. Os guardrails e a passagem para humano continuam valendo.
- **Gemini pelo endpoint compatível**: se faltar algo essencial (ferramentas ou imagem), ele vira um
  adaptador próprio na mesma fase, e eu aviso antes.
