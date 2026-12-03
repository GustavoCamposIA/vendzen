# ADR 0017 — Base de conhecimento (busca híbrida) e texto derivado da mídia

- Status: aceito (2026-12-03), Fase 4b.

## Contexto
O agente da Fase 4a responde só com o prompt. Para fechar o critério do MVP ele precisa responder com base no que a empresa sabe (preços, horários, políticas), sem inventar. Também precisa entender o que o cliente manda além de texto: áudio (muito comum no WhatsApp), foto e PDF.

A Anthropic não oferece embeddings nem transcrição de áudio. A ADR 0016 manteve a regra de cada empresa pagar o próprio uso de IA.

## Decisão
1. **Fontes** (`ai_knowledge_sources`), de 4 tipos:
   - `texto`;
   - `arquivo`: PDF, DOCX, TXT/MD/CSV no bucket privado `knowledge/{org}/…`, até 10 MB;
   - `url`: página pública;
   - `faq`: `ai_faq_items`, um trecho por par pergunta/resposta.

   Indexar é o job `knowledge.index`, enfileirado por trigger quando a `revision` muda:
   - extrai o texto;
   - corta em trechos de ~800 tokens com 100 de sobreposição (`chunkText`);
   - gera os embeddings em lotes de 96;
   - **troca os trechos de uma vez** numa transação que confere a `revision`. Se a fonte mudou no meio, `RescheduleError`.

   Mesmo `content_hash` = não reindexa. Status: `pendente/indexando/pronta/falhou`.
2. **Embeddings pela OpenAI** (`text-embedding-3-small`, 1536 dimensões), com a chave **da empresa**:
   - provedor `openai` em `ai_provider_credentials`;
   - salvar a chave liga as finalidades `embedding` e `transcricao`;
   - a OpenAI nunca serve para a conversa (`providerFor` recusa).
3. **Busca híbrida** na função SQL `public.search_knowledge`:
   - os 20 melhores por cosseno (HNSW sobre `vector(1536)`) e os 20 melhores por texto completo em português (`tsvector` com `unaccent`, termos em OR);
   - fusão por RRF (k = 60);
   - `security invoker`: para `authenticated` a RLS vale; o worker filtra pela organização recebida.

   **Sem chave de embedding a busca é só por texto**, e a tela avisa. Ao cadastrar a chave depois, as fontes sem vetor entram na fila de novo.
4. **Fontes por versão do agente**: `ai_agent_versions.knowledge_source_ids uuid[]`, em vez da tabela `ai_agent_knowledge` do plano.
   - Fica junto da versão, que já é imutável depois de publicada (o trigger `ai_version_guard` cobre a coluna).
   - Publicar = congelar também as fontes.
   - Mudar as fontes cria ou edita o rascunho.
5. **Uso no turno**:
   - Antes do modelo, os 5 melhores trechos das fontes prontas da versão (consulta = mensagens do cliente desde a última resposta) entram no contexto variável, depois da última mensagem. Isso mantém o cache do prompt.
   - A ferramenta `buscar_conhecimento` só existe quando a versão tem fontes prontas.
   - Cada busca grava `knowledge_searches` (consulta, trechos e notas) e um passo `conhecimento` no trace.
   - O prompt da plataforma proíbe inventar preço, prazo ou política fora da base.
6. **Mídia do cliente → `messages.derived_text`** (job `media.derive`, por trigger quando `media_status` vira `ready`):
   - **áudio**: transcrição pela OpenAI (`gpt-transcribe`), finalidade `transcricao`. O custo é **por minuto** (`ai_pricing.per_minute_micros`, `llm_calls.audio_seconds`).
   - **imagem e PDF**: lidos pelo Claude (`claude-haiku-5-5`, esforço baixo, sem ferramentas). Usa a finalidade `leitura_midia` se existir; senão, a chave de conversa.
   - **DOCX/TXT**: lidos no worker, sem custo.

   Tudo entra em `llm_calls` e no orçamento (ADR 0019); orçamento estourado = não deriva. O turno do agente **espera** o texto derivado enquanto o download ou a leitura estão na fila, até 45 s da mensagem (`RescheduleError` a cada 4 s). Depois disso, segue sem ele. O plano dizia 30 s; 45 s cobrem o download do WAHA mais a transcrição de um áudio longo.
7. **URL com proteção SSRF**:
   - só `http(s)`;
   - DNS resolvido e checado: IP privado, loopback, link-local, CGNAT e ULA são recusados, e o IP literal também;
   - até 3 redirecionamentos, cada um checado de novo;
   - até 2 MB e 15 s;
   - o HTML vira texto no worker (`htmlToText`).
8. **API `/api/v1/ai/knowledge`**: fontes (listar, criar texto/URL/FAQ, ver, editar, apagar, reindexar) e busca. **Upload de arquivo só pela tela** nesta fase; o multipart na API fica para depois.
9. **Permissão** `ai.knowledge` (gerente). `ai_chunks.tsv`, `status` e os trechos não são graváveis por `authenticated`: só o worker os escreve.

## Consequências
- Uma terceira empresa (OpenAI) recebe trechos da base e os áudios dos clientes quando a empresa cadastra a chave. A tela de chaves diz para que ela serve. Sem ela, a busca funciona por palavras e o áudio fica sem texto: o agente só sabe que chegou um áudio.
- PDF escaneado (só imagem) na base não tem texto: a fonte fica `pronta` com 0 trechos ou `falhou`, com o motivo. OCR de fonte fica para depois. Já o PDF **do cliente** é lido pelo Claude, que entende páginas escaneadas.
- LGPD: anonimizar o contato apaga `derived_text`, os traces e as buscas das conversas dele. Apagar a fonte leva os trechos e o arquivo.
- Trocar o modelo de embedding exige reindexar tudo: `embedding_model` fica gravado na fonte para detectar isso.
- A busca é por organização e pelas fontes da versão. O teste de banco garante que uma org nunca recebe trecho de outra.
