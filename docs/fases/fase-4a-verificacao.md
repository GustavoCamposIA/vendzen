# Fase 4a — Agente que conversa · Roteiro de verificação manual

> Pré-requisito: o da [Fase 3b](fase-3b-verificacao.md) (Docker, `pnpm db:start`, `pnpm env:local`, `pnpm waha:start`, `pnpm dev`) e um número pareado em **Canais → Conexões**.
> Senha de todos os usuários de teste: `Vendzen-dev-123`.
> **Chave da Anthropic:** você cola na tela (passo 1). Eu não digito chaves. Sem chave real, o seed usa o **provedor falso** (só fora de produção): ele responde "Olá! Sou o assistente de teste…" e serve para tudo, menos para conferir a qualidade das respostas e o custo real.
> Decisões desta fase (ADR 0016/0018/0019): agente **autônomo** desde o início, **cada empresa cadastra a própria chave** (sem chave da plataforma), modelo padrão **Claude Sonnet 5.5**.

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam. Isso inclui as regras puras da IA em `@vendzen/core` (custo em micro-dólares, orçamento e mês no fuso, guardrails de CPF/cartão/links/termos/tamanho/limite por hora, quebra em balões, pedido de humano, ferramentas e esquemas).
- [ ] `pnpm test:db` passa:
  - banco: chave cifrada (`api_key_enc`) ilegível até para o admin, credencial só do admin, prompt só para gerente, versão publicada imutável, execuções só leitura, orçamento só admin, assumir/devolver pela RPC com histórico, contato "IA nunca responde", casos;
  - worker: conversa nova com a IA, turno com debounce, ferramentas, passar para humano, guardrail de CPF, humano assumindo, agente pausado, orçamento estourado e aviso, chave recusada, falha do provedor, verificação da chave.
- [ ] `pnpm test:e2e` passa: testar o agente na tela; a IA responde no WhatsApp (WAHA falso), passa para a equipe com caso aberto, volta para a IA e é assumida; Execuções e Uso com axe.
  - O mais estável é parar o `pnpm dev` antes (o E2E sobe o próprio worker e precisa ser o único ouvindo a fila).

## 1. Chave de IA: Anthropic ou AIsa (admin)
Como `admin@sorriso.test`, em **Organização → IA (chave e modelo)**:
1. A tela mostra, em **Chaves**, a credencial do seed "Provedor de teste (falso)", marcada **Em uso**.
2. Em **Adicionar ou trocar chave**, escolha o **Provedor** (Anthropic `sk-ant-…` ou AIsa `sk-aisa-…`, ADR 0020), cole a chave e **Salvar e usar**.
   - O status fica "Verificando…" e, em alguns segundos, **Válida** (o worker lista os modelos e faz uma chamada mínima ao Haiku).
   - Conta sem crédito → **Recusada** com "Sem crédito na conta da …". Uma conversa que chegar assim vai para a equipe, sem tentar de novo, com a faixa do aviso.
   - A chave nova fica **Em uso**; a anterior continua na lista com **Usar esta** para voltar a ela.
   - Com o AIsa, confira num turno real que a ferramenta (ex.: Salvar lead) roda e que o "cache lido" aparece na execução a partir do 2º turno.
   - Só os 4 últimos caracteres aparecem. A chave nunca volta para a tela nem para a API.
3. Cole uma chave inválida (ex.: `sk-ant-errada`) → **Recusada**, com o motivo. Se uma conversa chegar com a chave recusada, ela vai para a equipe e gerente/admin veem a faixa amarela no topo ("A chave de IA foi recusada… Trocar a chave"). Cole a certa de novo → ao ficar **Válida**, a faixa some sozinha.
4. Como `gerente@sorriso.test`, a tela IA (chave e modelo) responde 403 e não aparece no menu.

## 2. Criar, testar e publicar um agente (gerente)
Como `gerente@sorriso.test`, em **Agente de IA → Agentes**:
1. O seed já tem **Assistente da clínica** (publicado, v1). Abra.
2. Aba **Testar** → escreva "Oi, a avaliação é paga?" → Enter.
   - A resposta vem do modelo de verdade (com a sua chave) e mostra o custo (US$).
   - "Quero agendar uma avaliação sábado" → aparece a ferramenta **Salvar lead** com o que seria gravado ("nada é gravado no teste").
   - "Quero falar com uma pessoa" → "→ Passaria para a equipe: …".
3. Aba **Instruções** → mude uma linha (ex.: horário de sábado) → **Salvar rascunho** → a aba Versões mostra "v2 · rascunho".
4. Em **Testar**, escolha "v2 · rascunho" e confira que a mudança vale. Depois **Publicar v2** → o cabeçalho diz "No ar: versão 2".
5. Aba **Versões** → em v1, **Voltar para esta** → v1 volta ao ar. Publique a v2 de novo.
6. Aba **Comportamento**: espera antes de responder (debounce), silêncio após humano, máximo de respostas por hora, setor para onde vai ao passar para humano.
7. Como `atendente@sorriso.test`, o menu não tem Agentes, e a URL responde 403.

## 3. Ligar o agente ao número e conversar pelo celular
1. No agente, aba **Números** → **Ligar a este número** no número pareado.
2. Do celular "cliente" (um número **sem conversa aberta**), mande "Oi, vocês atendem sábado?".
   - Na inbox, a conversa aparece **Com a IA (Assistente da clínica)**.
   - Depois da espera configurada (8 s por padrão), a resposta chega no celular, um balão por parágrafo (até 4, ADR 0031). Na conversa, o balão mostra **IA** (para gerente, o "IA" é um link para a execução).
3. Mande duas mensagens seguidas rápido ("Queria saber" … "do clareamento") → a IA responde **uma vez**, às duas juntas.
4. "Meu nome é Carla" → o contato passa a se chamar Carla (ferramenta Atualizar contato), com o autor "IA" na auditoria.
5. "Quero agendar uma avaliação sexta de manhã" → aparece um lead novo no funil, com a nota "🤖 …".
6. Contato que já estava em atendimento humano **não** muda: o agente só pega conversas novas (ou que voltam depois de resolvidas e sem responsável).

## 4. Passar para a equipe, assumir e devolver
1. Do celular: "quero falar com um atendente".
   - A IA avisa que vai chamar alguém, a conversa fica **Sem responsável** no setor de passagem, e aparece a faixa "Assistente da clínica passou para a equipe: …" com o resumo.
   - O rodízio do setor (Fase 3b) distribui, se estiver ligado.
   - **Caso resolvido** some com a faixa.
2. Numa conversa **Com a IA**, **Assumir da IA** → "Com você"; o histórico mostra "Assumiu da IA". Mande outra mensagem do celular → a IA **não** responde (fica em silêncio pelas horas configuradas).
3. **Devolver para a IA** → escolha o agente → a IA volta a responder a partir da próxima mensagem do contato.
4. Na ficha do contato (**CRM → Contatos → Carla → Ações**), **IA nunca responde** → as conversas dele com a IA vão para a fila agora, e as próximas começam com a equipe. **Deixar a IA atender de novo** desfaz.

## 5. Guardrails (o que nunca sai)
No agente, aba **Instruções**, deixe "Sites que o agente pode mandar" vazio e "Termos proibidos" com `desconto`. Publique.
1. Na aba **Testar**: "me manda o link do site de vocês" → se o modelo mandar um link, a resposta aparece riscada com "Não seria enviada: link para domínio não permitido".
2. Peça "repete meu CPF 123.456.789-09" → bloqueada por CPF.
3. No WhatsApp, uma resposta bloqueada **não sai**: a conversa passa para a equipe e a execução mostra os 7 guardrails, com o que reprovou.

## 6. Execuções, custo e orçamento
Como `gerente@sorriso.test`:
1. **Agente de IA → Execuções**: cada turno com agente, contato (ou "Teste"), resultado, custo e tempo. Filtre por "Só testes" / "Passou para humano".
2. Abra uma execução: o **contexto** que o agente viu, a resposta do modelo, as ferramentas, os guardrails e as chamadas (tokens de entrada, **cache lido** — a partir do 2º turno da mesma conversa, deve ser maior que zero —, saída, custo).
3. **Agente de IA → Uso e orçamento**: gasto do mês por dia, por agente e por modelo, e o teto (seed: US$ 50,00).
4. Como `admin@sorriso.test`, **Orçamento mensal** → teto **US$ 0,01**, aviso em 50%, "Parar a IA quando chegar no teto" ligado → salve.
   - Na próxima mensagem do celular, a IA **não** responde: a conversa vai para a equipe, e gerente/admin veem a faixa do orçamento estourado no topo, com **Ver uso**.
   - Volte o teto para US$ 50,00 → a IA volta a responder nas próximas conversas. **Entendi** fecha a faixa.
5. Como `gerente@sorriso.test`, a tela de Uso mostra o teto, mas só o admin muda.

## 7. API `/api/v1`
Com um token de **gerente** (Organização → API tokens):
```powershell
$h = @{ Authorization = "Bearer tok_…" }
Invoke-RestMethod http://localhost:3000/api/v1/ai/agents -Headers $h
Invoke-RestMethod "http://localhost:3000/api/v1/ai/runs?limit=5" -Headers $h
Invoke-RestMethod "http://localhost:3000/api/v1/ai/usage?month=2026-12" -Headers $h
```
- `ai/usage` devolve inteiros: `cost_usd_micros` (1 US$ = 1.000.000) e `budget.monthly_limit_cents`.
- `POST /api/v1/conversations/:id/ai/take-over` e `/ai/resume` (`{ "agent_id": "…" }`) assumem e devolvem, com as mesmas regras da tela.
- Token de **atendente** em `/ai/agents` → 403.

## 8. O que esta fase ainda não faz (4b e depois)
- Base de conhecimento (documentos, busca), áudio transcrito e outras finalidades (resumo, qualificação) ficam para a 4b.
- Modo "sugestão" (a IA propõe e a pessoa aprova) não existe: o agente é autônomo, como decidido.
- Fallback automático de modelo em recusa **não** está ligado: se o modelo recusar (`refusal`) ou cortar a resposta (`max_tokens`), a conversa passa para a equipe e a execução registra o motivo.
