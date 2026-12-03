# Fase 4 — Agente de IA v1 · Plano (4a + 4b)

> Status: **aprovado pelo dono em 2026-12-03 para começar a 4a**, com três decisões dele:
> 1. **Agente autônomo desde o início**: responde sozinho. O modo "sugestão" sai da 4a (a coluna fica prevista para quando for pedido).
> 2. **Cada cliente cadastra a própria chave** (BYOK). Não há chave da plataforma: sem credencial válida, a IA não responde.
> 3. **Modelo padrão: Claude Sonnet 5.5** (`claude-sonnet-5-5`), trocável por versão do agente.
> Fonte: spec §3 (tabelas de IA), §4.3, §5 (turno do agente), §8 item 4 e §9 (critérios do MVP).
> Modelos e preços da Anthropic conferidos em 2026-12-03 (tabela abaixo). A Anthropic **não tem API de embeddings nem de transcrição de áudio**, o que pesa nas decisões 2 e 5.

A fase é dividida em duas entregas. Cada uma tem migrations, testes, roteiro manual e fica demonstrável sozinha.

| Entrega | Resultado que dá para mostrar |
|---|---|
| **4a — Agente que conversa** | Ligar um agente a um número. Ele responde no WhatsApp com o prompt dele, atualiza o contato, cria ou move o lead e passa para um humano quando pedem ("quero falar com humano"), com auditoria e o bot silenciado. Estourar o orçamento para as respostas e gera aviso. Cada turno tem trace e custo. |
| **4b — Conhecimento e mídia** | Subir textos, arquivos, páginas e FAQ como base de conhecimento. O agente responde com base nela (busca vetorial por tenant), e áudio, imagem e PDF do cliente viram texto que o agente entende. Fecha o critério do MVP. |

---

## Decisões que proponho (viram ADRs)

1. **ADR 0016: camada de IA própria e fina (`packages/ai`), com o SDK oficial da Anthropic, em vez do Vercel AI SDK.**
   - A spec sugere o Vercel AI SDK. Proponho uma interface pequena nossa (`LlmProvider`: `chat` com tools, `embed`, `transcribe`), com adaptadores por provedor. O de conversa usa o `@anthropic-ai/sdk`.
   - Motivo: o custo exato e o orçamento dependem dos detalhes de cada provedor. Na Anthropic isso inclui tokens de cache lidos e gravados, recusa com fallback no servidor e ferramentas com `strict`. Uma camada genérica esconde parte disso, e é justamente o que vai na conta do cliente.
   - O desenho continua aberto a vários provedores: `ai_provider_credentials` e `ai_purpose_bindings` escolhem provedor e modelo **por finalidade** (conversa, embedding, transcrição, leitura de mídia). OpenAI, Google e OpenRouter para conversa entram como adaptadores quando forem pedidos.
   - Há um provedor **falso e determinístico** para testes e E2E: nenhum teste chama API paga. Ele só liga com `NODE_ENV !== 'production'`.
   - Chaves ficam em `api_key_enc` (AES-GCM, chave derivada da `DATA_ENCRYPTION_KEY`, como o segredo do webhook). A tela mostra só os 4 últimos dígitos e `authenticated` nunca recebe grant de SELECT na coluna.
2. **ADR 0017: embeddings pela OpenAI, pgvector com busca híbrida.**
   - Como a Anthropic não faz embeddings, a finalidade `embedding` usa um modelo da OpenAI (`text-embedding-3-small` ou o sucessor atual; confiro modelo e preço ao implementar). A coluna fica com dimensão fixa: trocar de modelo = reindexar (há botão para isso).
   - A busca junta vetor (HNSW, cosseno) com texto completo em português (`tsvector`) por *reciprocal rank fusion*. Isso acerta nomes de produto, códigos e preços, onde só vetor erra.
   - Sempre filtrada por `organization_id` com RLS.
3. **ADR 0018: o turno do agente roda no worker, com debounce, guardrails antes de enviar e handoff por RPC.**
   - Mensagem recebida numa conversa da IA → trigger cria o job `agent.turn` com `dedupe_key` por conversa e `run_at = agora + 8 s`. Cada nova mensagem empurra o horário (debounce), e o turno responde a todas juntas.
   - O worker trava a conversa (`pg_advisory_xact_lock`), reconfere tudo (ainda é da IA? não silenciada? contato autorizado e sem `force_human`? orçamento ok?) e só então chama o modelo.
   - A resposta entra como mensagem `out/queued` com `sent_via='ai_agent'`: passa pelo mesmo anti-ban e pela mesma fila do `message.send` da 3b.
   - Handoff sempre por `assign_conversation` (vai para a fila do setor e o rodízio distribui). Ele grava `assignment_events` com o motivo, preenche `bot_silenced_until` e abre um `agent_cases` com resumo.
   - A IA age como ator `ai_agent` (`actor_kind`, `actor_id` = agente) e com as permissões do papel `agent`: o mesmo RBAC dos humanos.
4. **ADR 0019: custo em micro-dólares e orçamento mensal por organização.**
   - O provedor cobra em dólar e um turno custa frações de centavo, então o custo de cada chamada fica em `cost_usd_micros bigint` (milionésimos de dólar): inteiro, sem float, como manda a regra de dinheiro.
   - O teto da org fica em `ai_budgets.monthly_limit_cents` + `currency = 'USD'`.
   - Preços em `ai_pricing` (por modelo, com vigência). Ficam editáveis pelo platform admin, porque o preço muda.
   - Antes de cada chamada: gasto do mês + estimativa < teto? Se não, o turno não roda, a conversa vai para humano e nasce um alerta. Um turno em andamento pode passar um pouco do teto; fica documentado.
   - Aviso em 80% e parada em 100%.
5. **Transcrição de áudio pela OpenAI e leitura de imagem/PDF pelo Claude (4b).**
   - Áudio no WhatsApp é muito comum no Brasil e a Anthropic não transcreve, então a finalidade `transcricao` usa a OpenAI.
   - Imagem e PDF o Claude lê direto (visão), e o resultado vai para `messages.derived_text`, que também aparece na inbox.

### Modelos e custo (conferido em 2026-12-03)

| Modelo | ID | Entrada / saída por 1 M tokens | Cache lido | Custo estimado por resposta* |
|---|---|---|---|---|
| Claude Opus 5.5 (o melhor, recomendado) | `claude-opus-5-5` | US$ 4 / US$ 20 | US$ 0,20 | ~US$ 0,02 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | US$ 2 / US$ 10 | US$ 0,10 | ~US$ 0,01 |
| Claude Haiku 5.5 (o mais barato) | `claude-haiku-5-5` | US$ 0,10 / US$ 0,50 (até 100 k de prompt) | — | ~US$ 0,001 |

\* Estimativa para ~6 k tokens de contexto (5 k vindos do cache) e ~800 de saída, raciocínio incluído. Mil respostas por mês ficam perto de US$ 20 (Opus), US$ 10 (Sonnet) ou US$ 1 (Haiku). O número real aparece em **Uso e orçamento** desde o primeiro dia.

O modelo é escolhido **por versão do agente**: a org pode usar um no atendimento e outro na leitura de mídia. Pontos da API atual que entram no desenho:
- Prompt fixo primeiro, para o cache funcionar: regras da plataforma, prompt da versão e ferramentas em ordem estável. O que muda a cada turno (data e hora, lead, trechos do RAG) vai depois, numa mensagem de sistema no meio da conversa. O trace confere `cache_read_input_tokens`.
- O raciocínio é sempre ligado nesses modelos e controlado pelo `effort` (configurável na versão; começa em `low`).
- Não existe "forçar ferramenta". Usamos `tool_choice: auto` com `strict: true` e validação Zod de toda entrada.
- Recusa do modelo (`stop_reason: refusal`) → fallback do servidor. Se ainda recusar, vai para humano.

## Como um turno passa pelo sistema

1. Chega mensagem numa conversa com `assignee_kind = 'ai_agent'` → job `agent.turn` com debounce de 8 s.
2. O worker reconfere as condições (decisão 3). Se alguma falhar, registra a execução como `skipped` com o motivo e para. Exemplo: o atendente respondeu no meio, ou seja, assumiu.
3. Monta o contexto: últimas mensagens (com `derived_text` de mídia), contato, lead e etapa (com `agent_stage_hint`), dados da org e, na 4b, os trechos mais relevantes da base.
4. Chama o modelo com as ferramentas, no máximo 5 voltas de ferramenta por turno.
5. **Guardrails antes de enviar** (funções puras em `@leadify/core`, cada resultado em `before_send_traces`):
   - resposta vazia ou longa demais (no máximo 2 balões);
   - conversa mudou durante o turno (mensagem nova → refaz o turno; humano assumiu → descarta);
   - CPF ou cartão na resposta;
   - link fora da lista permitida da org;
   - teto de respostas da IA por conversa por hora (protege contra loop com outro robô);
   - termos bloqueados que a org configurou.
   Se falhar, não envia e vai para humano com o motivo.
6. Envia: mensagem `queued` (ou rascunho "sugestão da IA", se o agente estiver no modo sugestão). Depois, anti-ban e fila.
7. Registra a execução (`ai_agent_runs`), cada chamada (`llm_calls` com tokens e custo), os passos (`agent_turn_traces`: contexto, buscas, ferramentas com entrada e saída, guardrails) e atualiza o gasto do mês.
8. Handoff, se houver gatilho:
   - o cliente pediu humano (o modelo chama a ferramenta, e há uma checagem de palavras como "humano" e "atendente" como rede de segurança);
   - o cliente ficou irritado (o prompt da plataforma instrui a passar adiante; a análise de sentimento por mensagem é da Fase 6);
   - pergunta fora do escopo do agente;
   - lead entrou numa etapa `requires_human`;
   - contato com `force_human`;
   - orçamento estourado;
   - guardrail reprovado;
   - erro repetido do provedor.

### Quem a IA atende
- Cada número (`channel_sessions`) pode ter um **agente padrão**. Conversa nova nesse número nasce com a IA, em vez de ir para o rodízio.
- O contato que escreve para um número com agente ganha `ai_authorized_at`: foi ele quem iniciou. Contato criado na mão ou importado só é atendido pela IA depois que alguém autorizar.
- Nesta fase a IA **só responde**: não inicia conversa. Follow-ups são da Fase 6.
- Atendente que responde ou clica em **Assumir** numa conversa da IA tira a IA dela (silencia e atribui a si). **Devolver para a IA** desfaz. As duas ações passam pela RPC e ficam no histórico.

---

## 4a — Agente que conversa

### Banco (migration `…_ia.sql`)

| Tabela | Essencial |
|---|---|
| `ai_provider_credentials` | org (ou nula = credencial da plataforma), provider (`anthropic`/`openai`), nome, `api_key_enc`, `key_last4`, status da última verificação. Sem SELECT da chave para `authenticated`; gravar e testar só por action com `ai.credentials`. |
| `ai_purpose_bindings` | org, finalidade (`conversa`, `embedding`, `transcricao`, `leitura_midia`, `resumo_handoff`), credencial, modelo. unique(org, finalidade). |
| `ai_agents` | nome, descrição, status (`ativo/pausado/arquivado`), `published_version_id`, modo (`autonomo`/`sugestao`), setor de destino do handoff, tempo de silêncio após handoff (padrão 24 h). |
| `ai_agent_versions` | agente, número, `system_prompt`, modelo, effort, ferramentas ligadas, guardrails (jsonb: links permitidos, termos bloqueados, teto por hora), criada por, `published_at`. Imutável depois de publicada. Editar cria um rascunho; publicar troca o `published_version_id`; voltar = publicar uma versão antiga. |
| `channel_sessions` (+) | `default_ai_agent_id`. |
| `conversations` (+) | FK de `assignee_agent_id` para `ai_agents` (prevista desde a 3a), `last_handoff_at`, `last_handoff_reason`. |
| `ai_agent_runs` | conversa, agente, versão, mensagens que dispararam, status (`replied/suggested/handoff/skipped/failed/budget_blocked`), motivo, custo total (`cost_usd_micros`), latência, se foi teste. |
| `agent_turn_traces` | run, passos (jsonb): contexto resumido, buscas, ferramentas com entrada e saída, guardrails. Tem PII, por isso retenção de 90 dias e anonimização em cascata com o contato. |
| `llm_calls` | run (opcional), org, provider, modelo, finalidade, tokens de entrada, saída, cache lido e cache gravado, `cost_usd_micros`, `stop_reason`, `request_id` do provedor, latência. Índice (org, created_at) para a soma do mês. |
| `before_send_traces` | run, guardrail, resultado, detalhe. |
| `ai_pricing` | provider, modelo, preços por milhão (entrada, saída, cache lido, cache gravado) em micro-dólares, `effective_from`. Tabela da plataforma (sem org), leitura para todos e escrita só pelo platform admin. |
| `ai_budgets` | org, `monthly_limit_cents`, `currency`, `alert_percent` (80), `hard_stop` (sim). |
| `ai_alerts` | org, tipo (`budget_80`, `budget_100`, `provider_error`, `credential_invalid`), mensagem, criado, reconhecido por/em. |
| `agent_cases` | conversa, agente, run, motivo, resumo para o humano, status (`aberto/resolvido`), resolvido por. O chat interno de casos fica para depois. |

- Toda tabela de org: RLS, grants explícitos, trigger de auditoria nas de configuração (agentes, versões, credenciais, bindings, orçamento) e fixtures nos dois tenants.
- `llm_calls`, `ai_agent_runs` e traces não passam pela auditoria por trigger: são o próprio registro.
- Visibilidade: execuções e traces só para gerente ou acima; o atendente vê na conversa só o selo "enviada pela IA" e o resumo do caso.

### Permissões novas (`PERMISSIONS`)
- `ai.manage` (gerente+): agentes, versões, testar, publicar, ligar agente ao número.
- `ai.runs.view` (gerente+): execuções, traces e uso.
- `ai.credentials` e `ai.budget` (admin): chaves, finalidades e teto.
- `conversation.ai_toggle` (atendente+): assumir e devolver para a IA, nas conversas que ele já pode ver.

### Ferramentas do agente (v1)
Todas validadas com Zod e executadas com `withOrg` + `actor_kind='ai_agent'`:
- `atualizar_contato`: nome, e-mail e campos personalizados permitidos. Nunca CPF.
- `salvar_lead`: cria ou atualiza o lead da conversa (funil e etapa pelo nome entre os permitidos, valor em centavos, observação). Etapa com `requires_human` → handoff depois de mover.
- `criar_tarefa`: tarefa para o dono da carteira ou para o setor ("ligar amanhã às 10h").
- `transferir_para_humano`: motivo + resumo.
- `buscar_conhecimento` (entra na 4b).

### Worker (novos jobs)
- `agent.turn`: o turno descrito acima. Erro do provedor tem backoff (até 3 tentativas). Depois disso, handoff + alerta.
- `ai.credential_check`: testa a chave ao salvar (chamada mínima) e marca o status.
- `agent_turn_traces.cleanup`: apaga traces com mais de 90 dias, junto com o `media.cleanup`.

### Telas (grupo **IA** na navegação)
- **Agentes** (`/ia/agentes`): lista, criar e, por agente, as abas abaixo.
  - Prompt e modelo.
  - Ferramentas e guardrails.
  - **Testar**: conversa simulada na tela, sem WhatsApp. O custo conta no orçamento, marcado como teste.
  - Versões: publicar e voltar.
  - Números ligados.
- **Execuções** (`/ia/execucoes`): lista filtrável por agente e status; o detalhe mostra o trace passo a passo, com custo e tokens de cada chamada.
- **Uso e orçamento** (`/ia/uso`): gasto do mês por agente, modelo e dia; teto e alerta. Os avisos de 80% e 100% viram faixa no topo do app para gerente e admin.
- **Provedores** (`/configuracoes/ia`, admin): chaves (só os 4 últimos dígitos), status do teste e modelo por finalidade.
- **Inbox**:
  - selo "IA" na lista;
  - mensagens da IA com "enviada pela IA · ver execução" (o link só aparece para gerente);
  - botões **Assumir** e **Devolver para a IA**;
  - no modo sugestão, um cartão "Sugestão da IA" com Enviar, Editar e Descartar;
  - caso aberto com resumo no topo da conversa.
- **Contato**: chave "IA nunca responde" (`force_human`) e autorizar ou revogar a IA, se ainda não houver na tela.

### API `/api/v1`
- `GET/POST /ai/agents`, `GET/PATCH /ai/agents/:id`, `POST /ai/agents/:id/versions` e `POST /ai/agents/:id/versions/:vid/publish`.
- `GET /ai/runs` e `GET /ai/runs/:id`; `GET /ai/usage?month=`.
- `POST /conversations/:id/ai/take-over` e `POST /conversations/:id/ai/resume`.
- Chaves **não** têm rota de API: só tela de admin com MFA.

### Testes
- **Unitários** (`@leadify/core` e `packages/ai`):
  - custo a partir do uso e do preço (inclusive cache);
  - avaliação do orçamento;
  - cada guardrail;
  - junção das mensagens do debounce;
  - montagem do prompt com a parte fixa idêntica entre turnos (garante o cache);
  - parser das ferramentas.
- **Banco** (`pnpm test:db`):
  - RLS e isolamento de todas as tabelas novas;
  - `api_key_enc` sem SELECT para `authenticated`;
  - versão publicada imutável;
  - atendente não lê traces.
- **Worker** (com o provedor falso):
  - turno responde e grava run, chamadas e custo;
  - debounce junta 3 mensagens num turno só;
  - "quero falar com humano" → handoff, `assignment_events` com motivo, silêncio e caso;
  - etapa `requires_human` → handoff;
  - orçamento estourado → `budget_blocked`, alerta e conversa para humano;
  - atendente respondeu no meio → a IA descarta a resposta;
  - erro do provedor 3 vezes → handoff + alerta.
- **E2E** (Playwright + axe, provedor falso):
  - criar agente, testar na tela, publicar e ligar ao número;
  - webhook de entrada → resposta da IA aparece na inbox;
  - pedir humano → conversa vai para a fila com o motivo;
  - Assumir e Devolver;
  - orçamento baixo → faixa de aviso e sem resposta.
- **Roteiro manual com chave real** (`docs/fases/fase-4a-verificacao.md`): conversar pelo celular com o agente, conferir custo e cache no trace, pedir humano e estourar um teto de teste.

### Pronto quando
- Um agente ligado ao número responde no WhatsApp, atualiza o contato, cria ou move o lead e o trace mostra contexto, ferramentas e custo.
- "Quero falar com humano" gera handoff auditado (motivo em `assignment_events`), silencia o bot e abre caso.
- Estourar o orçamento para as respostas e mostra o aviso.
- Lint, typecheck, unitários, `test:db` e E2E verdes, e o roteiro manual feito com a chave real.

---

## 4b — Conhecimento e mídia

### Banco (migration `…_conhecimento.sql`)

| Tabela | Essencial |
|---|---|
| (extensão) | `vector` (pgvector, já vem no Supabase). |
| `ai_knowledge_sources` | org, tipo (`texto/arquivo/url/faq`), título, `storage_path` (arquivo no bucket privado `knowledge/{org}/…`), URL, `content_hash`, status (`pendente/indexando/pronta/falhou`), erro, total de trechos, modelo de embedding usado, indexada em. |
| `ai_agent_knowledge` | versão do agente ↔ fonte: cada versão escolhe quais fontes usa. |
| `ai_faq_items` | fonte, pergunta, resposta, posição. Cada item vira um trecho. |
| `ai_chunks` | org, fonte, ordem, conteúdo, tokens, `embedding vector(1536)`, `tsv tsvector` (português). Índices HNSW (cosseno) e GIN. RLS por org. |
| `knowledge_searches` | org, run (opcional), consulta, ids e notas dos trechos retornados. Alimenta o trace e a futura "Evolução da IA". |

### Regras
- **Indexar** (job `knowledge.index`):
  - extrai o texto: PDF, DOCX, TXT/MD e página web;
  - URL só com proteção SSRF (bloqueia IP privado e redirecionamento para fora; limites de tamanho e tempo);
  - corta em trechos de ~800 tokens com sobreposição;
  - gera embeddings em lote;
  - troca os trechos de uma vez só (a busca nunca vê a fonte pela metade);
  - mesmo `content_hash` → não reindexa (economiza).
- **Buscar**:
  - antes do modelo, os 5 melhores trechos das fontes da versão (busca híbrida) entram no contexto variável;
  - a ferramenta `buscar_conhecimento` deixa o agente procurar de novo com outras palavras;
  - o trace mostra quais trechos foram usados;
  - o prompt da plataforma manda não inventar preço, prazo ou política fora da base.
- **Mídia** (job `media.derive`, depois do `message.fetch_media`):
  - áudio → transcrição (finalidade `transcricao`);
  - imagem e PDF → texto (finalidade `leitura_midia`);
  - grava em `messages.derived_text`;
  - o custo entra em `llm_calls` e no orçamento;
  - o turno do agente espera o texto derivado (até 30 s) antes de responder.
- **LGPD**: anonimizar o contato apaga também `derived_text`, traces e as buscas ligadas a ele. Fonte apagada leva os trechos junto.

### Telas
- **Conhecimento** (`/ia/conhecimento`):
  - fontes com status e erro;
  - novo texto, upload de arquivo, URL e FAQ (editor de perguntas e respostas);
  - reindexar;
  - "testar busca": digita uma pergunta e vê os trechos e as notas.
- **Agente**: aba Conhecimento, para escolher as fontes da versão.
- **Inbox**: transcrição do áudio e texto lido da imagem ou PDF abaixo da mídia (recolhível).

### API `/api/v1`
- `GET/POST /ai/knowledge/sources`, `GET/PATCH/DELETE /ai/knowledge/sources/:id`, `POST /ai/knowledge/sources/:id/reindex` e `POST /ai/knowledge/search`.

### Testes
- **Unitários**: chunker (limites, sobreposição, texto com acento) e fusão dos rankings.
- **Banco**: RLS e isolamento de `ai_chunks` e das fontes; a busca de uma org nunca devolve trecho de outra.
- **Worker** (embeddings falsos e determinísticos):
  - indexar texto, FAQ e PDF;
  - reindexar troca tudo de uma vez;
  - hash igual não reindexa;
  - URL para IP privado é recusada;
  - áudio vira `derived_text` e o turno usa;
  - anonimizar limpa os derivados.
- **E2E**: criar FAQ → "testar busca" acha a resposta → ligar ao agente → pergunta pelo webhook → resposta usa o trecho (provedor falso devolve o trecho citado) → o trace mostra a busca.
- **Roteiro manual com chaves reais** (`docs/fases/fase-4b-verificacao.md`): subir o PDF de preços da clínica, perguntar pelo celular, mandar um áudio.

### Pronto quando
- Critério do MVP fechado: o agente, com base de conhecimento carregada, responde com base nela, cria ou atualiza o lead e move de etapa.
- Áudio e imagem do cliente viram texto que o agente usa e o atendente vê.
- Tudo verde (lint, typecheck, unitários, `test:db`, E2E) e o roteiro feito.

---

## Fora da Fase 4 (para não perder)
- **Fase 6:**
  - roteadores de intenção (vários agentes por número);
  - sentimento por mensagem;
  - memória da organização;
  - skills;
  - follow-ups (a IA iniciando conversa);
  - conversas "úteis" virando conhecimento com revisão humana.
- **Fase 7:** servidor MCP; administração avançada de versões (diff, canais por versão).
- **Fase 8:** mensagem de IA em campanhas.
- **Fase 9:**
  - Evolução da IA e propostas de melhoria com aprovação;
  - janela de 24 h da Meta Cloud API.
- **Quando forem pedidos:**
  - adaptadores de conversa da OpenAI, Google e OpenRouter;
  - chat interno dos casos (`agent_inbox_items`).
- **Billing** da IA para o cliente (cobrar o consumo): a medição fica pronta nesta fase, mas a cobrança fica para quando houver billing.

## O que preciso de você
1. **Aprovar o plano** e a divisão 4a/4b (começo pela 4a).
2. **Modo inicial do agente.** Recomendo que os dois modos existam (autônomo e sugestão para o atendente aprovar) e que agente novo nasça em **sugestão** até o gerente trocar. Ou prefere autônomo desde o início?
3. **Quem paga a IA.** Opções:
   - **(a)** chave da plataforma (sua), com teto por org;
   - **(b)** cada cliente cadastra a própria chave;
   - **(c)** os dois, com a da plataforma como padrão.
   Recomendo **(c)**: simples para o cliente e flexível para quem quiser a própria chave.
4. **Modelo padrão de conversa:** Opus 5.5 (melhor qualidade, ~US$ 0,02 por resposta), Sonnet 5.5 (~US$ 0,01) ou Haiku 5.5 (~US$ 0,001). Recomendo **Opus 5.5**. Dá para trocar por agente a qualquer momento.
5. **Chaves:** Anthropic para a 4a; OpenAI para a 4b (embeddings e transcrição). Você cola na tela de Provedores ou no `apps/web/.env.local`. Eu não digito chaves. Até lá, tudo roda e é testado com o provedor falso.
