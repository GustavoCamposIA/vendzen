# Fase 4b — Conhecimento e mídia · Roteiro de verificação manual

> Pré-requisito: o da [Fase 4a](fase-4a-verificacao.md) (`pnpm db:start`, `pnpm env:local`, `pnpm waha:start`, `pnpm dev`, um número pareado e uma chave de conversa válida, Anthropic ou AIsa).
> Senha de todos os usuários de teste: `Leadify-dev-123`.
> **Chave da OpenAI:** opcional, você cola na tela (passo 1). Eu não digito chaves. Sem ela, a busca é só por palavras e os áudios não são transcritos. O resto funciona.
> Decisões desta fase: [ADR 0017](../adr/0017-base-de-conhecimento-e-midia.md).

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam. Isso inclui em `@leadify/core`:
  - o cortador de trechos (limites, sobreposição, acentos);
  - HTML → texto;
  - endereço privado (SSRF);
  - custo por minuto;
  - a formatação dos trechos para o agente;
  - os esquemas da API.
- [ ] `pnpm test:db` passa.
  - **Banco**:
    - fontes e trechos só para o gerente;
    - status e trechos não graváveis pela tela;
    - mudar a FAQ põe a fonte na fila;
    - a busca nunca cruza organizações;
    - as fontes da versão publicada são imutáveis.
  - **Worker** (embeddings falsos):
    - FAQ indexada com vetor; mesmo conteúdo não reindexa;
    - busca só por texto sem chave; editar troca os trechos;
    - URL para 127.0.0.1, `localhost` e 169.254.169.254 recusada;
    - o turno usa a base; a ferramenta `buscar_conhecimento` só existe com fontes;
    - o áudio espera e é transcrito; sem chave fica sem texto; a imagem é descrita.
- [ ] `pnpm test:e2e` passa (pare o `pnpm dev` antes: o E2E sobe o próprio worker).

## 1. Chave da OpenAI (admin, opcional)
Como `admin@sorriso.test`, em **Organização → IA (chave e modelo)**:
1. O card **Base de conhecimento e áudio** diz que, sem chave da OpenAI, a busca é só por palavras e o áudio não é transcrito.
2. Em **Adicionar ou trocar chave**, escolha **OpenAI**, cole a chave (`sk-…`) e **Salvar e usar**.
   - Em alguns segundos fica **Válida**, com os selos **Em uso: Busca na base** e **Em uso: Áudio**.
   - A chave de conversa continua com **Em uso: Conversa**.
3. O card passa a mostrar os preços (embedding US$ 0,02/milhão de tokens; áudio US$ 0,0045/minuto).
4. As fontes que já existiam entram na fila de novo e, em instantes, mostram "busca por significado" no detalhe.

## 2. Base de conhecimento (gerente)
Como `gerente@sorriso.test`, em **Agente de IA → Base de conhecimento**:
1. O seed já tem **Perguntas frequentes** (FAQ, Pronta). Sem chave da OpenAI aparece o aviso **Busca só por palavras**.
2. **Testar busca**: "vocês aceitam convênio?" → o trecho da FAQ sobre convênio vem em 1º, com a relevância.
3. **Nova fonte → Arquivo**: suba o PDF da tabela de preços da clínica.
   - O status vai de **Na fila** → **Indexando…** → **Pronta**.
   - Em **Trechos** aparece o texto dividido (com "com vetor" se houver chave da OpenAI).
   - PDF escaneado (só imagem) → **Falhou** com "Não achei texto nesta fonte…".
4. **Nova fonte → Página da web**:
   - Com a URL pública do site da clínica → Pronta.
   - Com `http://localhost:3000` ou `http://192.168.0.1` → **Falhou** com "Endereço interno ou reservado…".
5. **Nova fonte → Texto**: cole horários e políticas → Pronta.
6. Edite a FAQ (mude uma resposta) e **Salvar**: a fonte volta a **Indexando…** e os trechos trocam de uma vez.
   - **Ler de novo** sem mudar nada também funciona: com o mesmo conteúdo, não gasta embedding.
7. Com chave da OpenAI, teste um sinônimo: "tem onde parar o carro?" acha o trecho de "estacionamento". Só por palavras, não acha.
8. Como `atendente@sorriso.test`: o menu não mostra Base de conhecimento e `/ia/conhecimento` responde 403.

## 3. Ligar a base ao agente (gerente)
Em **Agentes → Assistente da clínica → Conhecimento**:
1. Marque as fontes (FAQ, PDF de preços, texto) e **Salvar no rascunho**. Nasce ou é atualizado um rascunho.
2. Na aba **Testar**: "quanto custa uma limpeza?" → a resposta usa o preço do PDF.
   - A execução de teste mostra o passo **conhecimento**, com a consulta e os trechos.
   - Se o modelo usou a ferramenta, mostra também **buscar_conhecimento**.
3. Pergunte algo que não está na base ("vocês fazem implante de cabelo?") → o agente diz que vai verificar e não inventa.
4. **Publicar**. Em **Versões**, a nova versão mostra quantas fontes usa. A versão publicada não muda mais: trocar fontes cria rascunho.
5. Apagar uma fonte usada pelo agente avisa qual agente deixa de consultá-la.

## 4. Pelo celular (WhatsApp real)
Com o canal ligado ao agente (padrão da conexão) e um celular de teste:
1. Mande "qual o preço do clareamento?" → a IA responde com o valor do PDF.
   - Em **Agente de IA → Execuções**, o trace mostra o passo **conhecimento** com os trechos usados.
2. **Mande um áudio** perguntando o horário de sábado.
   - Na conversa, abaixo do áudio, aparece **Transcrição** (aberta), com o texto.
   - A IA responde ao que foi dito.
   - Sem chave da OpenAI, não há transcrição e a IA responde que recebeu um áudio, sem inventar o conteúdo.
3. Mande uma **foto** (ex.: de um documento ou de um sorriso) com legenda → abaixo da foto, **Descrição da imagem** (recolhível). A IA considera a descrição.
4. Mande um **PDF** (ex.: um pedido de orçamento) → **Conteúdo do documento** abaixo do arquivo. A IA usa o conteúdo.
5. Em **Uso e orçamento**, as chamadas de embedding, transcrição (por minuto) e leitura de mídia (Haiku) aparecem e somam no mês.

## 5. API
Com um token `tok_…` de gerente (**Organização → Tokens de API**):
- `GET /api/v1/ai/knowledge/sources` lista as fontes (snake_case, `chunk_count`, `status`).
- `POST /api/v1/ai/knowledge/sources` com `{"kind":"faq","title":"FAQ API","items":[{"question":"Tem estacionamento?","answer":"Sim, gratuito."}]}` e `Idempotency-Key` → 201. Repetir a chave devolve a mesma fonte.
- `PATCH`, `DELETE` e `POST …/sources/:id/reindex` (202) funcionam; um id de outra organização → 404.
- `POST /api/v1/ai/knowledge/search` com `{"query":"estacionamento"}` → trechos e `meta.mode` (`hibrida` ou `texto`).
- Upload de arquivo pela API não existe nesta fase (só pela tela).
- Token de atendente → 403.

## 6. LGPD
- Anonimizar um contato que mandou áudio: some o `derived_text` das mensagens dele. Também somem as buscas (`knowledge_searches`) e os traces das conversas dele.
- Apagar uma fonte de arquivo remove o arquivo do bucket `knowledge` e todos os trechos.

## Pronto quando
O agente, com a base carregada, responde com base nela pelo WhatsApp, entende áudio, foto e PDF do cliente, cria ou atualiza o lead e move de etapa (critério do MVP).
