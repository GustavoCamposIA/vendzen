# Fase 3b — Operação do atendimento · Roteiro de verificação manual

> Pré-requisito: o da [Fase 3a](fase-3a-verificacao.md) (Docker, `pnpm db:reset`, `pnpm env:local`, `pnpm waha:start`, `pnpm dev`) e um número pareado em Conexões.
> Senha de todos os usuários de teste: `Vendzen-dev-123`. Para os testes de setor e rodízio, use **duas janelas** (uma anônima): uma com `atendente@sorriso.test`, outra com `gerente@sorriso.test`.
> Atenção: `pnpm db:reset` apaga do banco local o número pareado. Depois do reset, pareie de novo (ou restaure a linha de `channel_sessions`).

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam. Isso inclui as regras do anti-ban (janela atravessando a meia-noite, fuso, degraus do aquecimento, exceção das 24 h), a detecção de STOP (positivos e negativos) e as variáveis das respostas rápidas.
- [ ] `pnpm test:db` passa:
  - banco: visibilidade por setor e supervisor, transferência pela RPC com histórico, `assignment_events` append-only, notas, rascunhos, respostas rápidas por setor, disponibilidade, opt-out, rate limit;
  - worker: retida fora do horário e liberada depois, teto por hora reagendando, aquecimento (conversa fria × resposta), STOP bloqueando o envio, rodízio com capacidade e fila, limpeza de mídia.
- [ ] `pnpm test:e2e` passa: nota interna, resposta rápida, rascunho, transferência com motivo, rodízio, Setores, Respostas rápidas e Proteção do número, com axe.
  - O mais estável é parar o `pnpm dev`, rodar `pnpm --filter web build` e depois `CI=true pnpm test:e2e`.

## 1. Setores e distribuição (gerente)
Como `gerente@sorriso.test`, em **Organização → Setores e distribuição**:
1. Os setores do seed: **Comercial** (rodízio ligado; Alice atendente, Gabriel supervisor) e **Pós-venda** (distribuição manual).
2. **Novo setor** "Financeiro" com o rodízio desligado → aparece com o selo "Distribuição manual".
3. Adicione Alice ao Financeiro, depois **Tornar supervisor** e **Tirar supervisão**.
4. Na tabela **Atendentes**, mude a capacidade da Alice para 3 → "Capacidade salva".
5. **Arquivar** o Financeiro → some da lista e das escolhas da inbox.
6. Como `atendente@sorriso.test`, a tela responde 403 e não aparece no menu.

## 2. Rodízio (duas janelas)
1. Em **Canais → Conexões**, como `admin@sorriso.test`, **Editar** o número pareado → **Setor de entrada: Comercial**.
2. Janela da atendente: no topo da inbox, **Meu status → Disponível**.
3. Do celular "cliente" (um número que ainda não conversou), mande uma mensagem.
   - Em poucos segundos a conversa aparece **com Alice Atendente**, sem ninguém clicar.
   - Na conversa, a linha "Distribuída para Alice Atendente — Rodízio automático".
4. Atendente em **Offline**, outro número "cliente" escreve → a conversa fica **Sem responsável** no Comercial, e o cabeçalho mostra "1º na fila".
5. Atendente volta para **Disponível** → a conversa da fila vai para ela sozinha.
6. Janela do gerente: a tela de Setores mostra o status e as conversas abertas da Alice mudando sem recarregar.

## 3. Transferir, assumir, adiar
Como `atendente@sorriso.test`, numa conversa:
1. **Transferir** → para "Gabriel Gerente", motivo "Cliente pediu desconto" → "Conversa transferida". Na conversa: "Alice transferiu para Gabriel Gerente — Cliente pediu desconto".
2. Janela do gerente: a conversa aparece nas "Minhas" dele.
3. **Transferir** só o setor (Pós-venda), sem pessoa → a conversa fica sem responsável na fila do Pós-venda. A atendente, que não é desse setor, deixa de vê-la, salvo se o contato for da carteira dela.
4. **Adiar → 1 hora** → a conversa sai das "Abertas" e aparece em **Situação: Adiadas**, com o horário. **Adiar → Desfazer adiamento** a traz de volta. Se o cliente escrever, ela volta sozinha.
5. A lista mostra o **tempo de espera** (relógio) nas conversas em que a última mensagem é do cliente. Acima de 15 min, o selo fica destacado.
6. **Filtro por setor** na lista: só as conversas do setor escolhido.
7. Em **Análise → Auditoria**, as mudanças de responsável aparecem com quem fez.

## 4. Nota interna, respostas rápidas e rascunho
1. **Nota interna** → escreva → Enter → a nota aparece em amarelo, "Nota interna · você". No celular do cliente **nada chega**. O gerente vê a nota.
2. Em **Organização → Respostas rápidas** (gerente): **Nova resposta** com atalho `horario`, texto "Oi, {{contato.primeiro_nome}}! Atendemos das 8h às 18h. — {{atendente.primeiro_nome}}", visível para toda a organização.
3. Na conversa, digite `/hor` → a lista aparece → Enter → o texto entra com o primeiro nome do contato e o seu. Setas escolhem; Esc fecha.
4. Uma resposta restrita a "Só o setor Pós-venda" não aparece para a atendente (que não está nesse setor).
5. Escreva algo sem enviar, troque de conversa e volte (ou recarregue) → o rascunho continua lá. Envie → o rascunho some.

## 5. Proteção do número (anti-ban)
Como `admin@sorriso.test`, em **Conexões**, o card do número mostra **última hora**, **hoje**, **retidas**, **horário de envio** e **aquecimento** (dia X de 14).
1. **Proteção** → marque "Só enviar dentro do horário" com um horário que **já passou** hoje → salve.
2. Como atendente, mande uma mensagem → ela fica com o relógio amarelo e "Retida: Fora do horário de envio: sai … às HH:MM". O card mostra "Retidas agora: 1".
3. **Proteção** → mude o fim do horário para mais tarde → em até alguns segundos depois do próximo reagendamento (ou no horário de abertura), a mensagem sai e chega no celular.
4. **Proteção** → "Por hora: 1" → mande duas mensagens → a segunda fica "Retida: Limite de 1 mensagens por hora…" e sai sozinha quando a janela libera. Volte para 60.
5. Aquecimento: conversa iniciada pela equipe com um contato que nunca respondeu conta no teto do aquecimento; resposta a quem escreveu nas últimas 24 h não conta.

## 6. STOP (descadastro)
1. Do celular "cliente", mande só **"Parar"** (ou "SAIR", "stop!").
   - A conversa mostra a faixa "O contato pediu para parar em …".
   - O campo de mensagem só aceita nota interna.
   - Uma mensagem já na fila para esse contato falha com o motivo.
2. Mande "não quero parar agora" de outro número → **não** é STOP.
3. Como gerente, **Reverter** (com o consentimento do contato) → a faixa some e o envio volta a funcionar. A reversão fica na auditoria.
4. Como atendente, em outra conversa: **⋯ → Marcar como "não quer receber"** → a mesma faixa aparece. Atendente não vê o botão Reverter.
5. Em **Conexões → Descadastro (STOP)**, edite as palavras (por exemplo, acrescente "cancelar") → passa a valer na próxima mensagem.

## 7. Retenção de mídia
1. Em **Organização**, "Retenção de mídia" define os dias.
2. O worker agenda a limpeza de hora em hora (uma vez por dia por organização). A mídia mais velha que o prazo some do Storage e a conversa mostra "Foto removida pela política de retenção".

## 8. API `/api/v1`
- `POST /api/v1/conversations/:id/assign` `{ "user_id": "…", "sector_id": "…", "reason": "…" }` → 200. Sem pessoa nem setor, devolve para a fila. Permissão `inbox.transfer`.
- `GET /api/v1/conversations/:id/notes` · `POST` `{ "body": "…" }` → 201 (honra `Idempotency-Key`).
- `GET /api/v1/quick-replies` (as que a pessoa vê) · `POST` / `PATCH` / `DELETE /api/v1/quick-replies/:id` (gerente).
- `GET /api/v1/sectors` (com membros) · `POST` (gerente).
- `GET /api/v1/conversations?status=snoozed&sector_id=…` filtra adiadas e setor; `PATCH /api/v1/conversations/:id` aceita `snooze_until` (ISO-8601 ou `null`).
- **Rate limit:** 120 req/min por token e 300 req/min por usuário de sessão, mais o teto diário do token (`daily_request_limit`). Toda resposta traz `X-RateLimit-Limit`, `X-RateLimit-Remaining` e `X-RateLimit-Reset`. Estourou: **429** `{ ok: false, error: { code: "rate_limited", … } }` com `Retry-After` em segundos.

## Pronto quando
- [ ] Setores e rodízio funcionando entre as duas janelas.
- [ ] Mensagem retida com o motivo visível e liberada depois.
- [ ] STOP pelo celular bloqueando o envio, e a reversão pelo gerente.
