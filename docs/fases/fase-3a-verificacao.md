# Fase 3a — Canal WhatsApp e inbox · Roteiro de verificação manual

> Pré-requisito: Docker Desktop rodando. Na raiz do projeto:
> `pnpm install` → `pnpm db:reset` (aplica a migration da Fase 3a e o seed) → `pnpm env:local` (acrescenta `WAHA_URL`, `WAHA_API_KEY` e `WAHA_WEBHOOK_BASE_URL` ao seu `.env.local`) → `pnpm waha:start` (sobe o WAHA em http://127.0.0.1:3100) → `pnpm dev` (web e worker).
> Senha de todos os usuários de teste: `Vendzen-dev-123`. Você precisa de um celular com WhatsApp (o número que vai ser pareado) e de outro WhatsApp para fazer o papel do cliente.

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam (inclui a normalização dos eventos do WAHA e o HMAC em `@vendzen/channels`).
- [ ] `pnpm test:db` passa:
  - banco: isolamento nas tabelas novas, visibilidade de conversa por papel, segredo do webhook ilegível, unicidade de `event_log` e de `external_id`;
  - worker com um WAHA falso: entrada de mensagem sem duplicar, `@lid`, acks, envio em ordem, erros legíveis, mídia no Storage.
- [ ] `pnpm test:e2e` passa: webhook assinado aparecendo na inbox em menos de 2 s, resposta chegando ao WAHA falso, leitor sem campo de envio, API `/v1` da inbox e axe na inbox e em Conexões.
  - Com o `pnpm dev` rodando, o passo de envio do E2E é pulado (o worker do dev disputaria a fila). Para rodá-lo inteiro, pare o `pnpm dev`; o mais estável é `pnpm --filter web build` e depois `CI=true pnpm test:e2e`.

## 1. Parear o número (Canais → Conexões)
Como `admin@sorriso.test`:
1. **Canais → Conexões** mostra a conexão "Recepção" do seed (desconectada).
2. **Conectar número** → nome "Meu celular" → deixe marcado "Criar lead quando chegar conversa nova" com o funil "Atendimentos" e a etapa "Novo" → **Criar e mostrar QR**.
3. O status vira "Aguardando QR" e o QR aparece. No celular: WhatsApp → Dispositivos conectados → Conectar dispositivo → leia o QR.
4. Em poucos segundos, sem recarregar, o status vira **Conectado** e aparecem o número e o nome do perfil.
5. Em **Início**, o passo "Conectar WhatsApp" fica concluído.
6. Como `atendente@sorriso.test`, Conexões mostra o número e o status, mas sem botões de gerenciar.

## 2. Receber
Do outro WhatsApp (o "cliente"), mande para o número pareado:
1. Um texto → em menos de 2 s aparece em **Atendimento** (aba "Sem responsável" e "Todas"), em negrito, com o contador de não lidas. Não precisa recarregar.
   - Um contato novo foi criado com o nome do perfil do WhatsApp, e um lead entrou na etapa "Novo" do funil. O quadro do funil atualiza sozinho.
2. Uma **foto** → aparece "Baixando foto…" e, em seguida, a imagem. Clique para abrir em tamanho cheio (link assinado de 5 minutos).
3. Um **áudio** → aparece o player; toca.
4. Um **documento** (PDF) → aparece o link com o nome do arquivo; baixa.
5. Mande uma segunda mensagem → nenhum contato ou lead novo é criado (mesma conversa).
6. Edite uma mensagem no celular do cliente → o texto muda e aparece "editada". Apague uma ("apagar para todos") → vira "Mensagem apagada".
7. Reaja com 👍 a uma mensagem sua → a reação aparece na bolha.

## 3. Responder
Como `atendente@sorriso.test`:
1. Abra a conversa → o contador de não lidas zera (a lista atualiza) e o WhatsApp do cliente mostra que foi visualizada.
2. **Assumir** → o cabeçalho mostra "Com você"; a conversa passa para a aba "Minhas".
3. Escreva e pressione **Enter** → a mensagem aparece com o relógio (na fila), depois ✓ (enviada), ✓✓ (entregue) e ✓✓ azul quando o cliente lê. **Shift+Enter** quebra a linha.
4. Passe o mouse numa mensagem do cliente → **Responder** → a resposta chega no celular citando a mensagem.
5. Clique no clipe → anexe uma imagem e um PDF → chegam no celular.
6. Mande uma mensagem pelo **celular pareado** (não pelo Vendzen) → ela aparece na conversa como enviada.
7. **Resolver** → a conversa sai das "Abertas". O cliente escreve de novo → ela reabre sozinha.
8. Com o leitor de tela ligado, uma mensagem nova do cliente é anunciada ("Nova mensagem de …").

## 4. Visibilidade (carteira, ADR 0009)
1. `atendente@sorriso.test` vê as conversas dele e as sem responsável; **não** vê a do José (que está com o gerente).
2. `gerente@sorriso.test` vê todas.
3. `leitor@sorriso.test` vê as conversas, mas sem campo de envio e sem Assumir/Resolver.
4. Ninguém do tenant "Horizonte" vê conversas da "Sorriso" (teste automático + `admin@horizonte.test`).

## 5. Falhas e reconexão
1. No celular, desconecte o dispositivo → em Conexões o status sai de "Conectado". Uma mensagem enviada nesse estado falha com o motivo "O número está desconectado…" e o botão **Reenviar**.
2. **Reconectar** → novo QR → leia → **Reenviar** a mensagem que falhou → ela chega.
3. `pnpm waha:stop` com o app aberto → Conectar mostra "O servidor do WhatsApp não respondeu…"; `pnpm waha:start` → volta a funcionar.
4. **Remover** a conexão "Meu celular" → some da lista; as conversas continuam no histórico, mas sem campo de envio ("A conexão desta conversa foi removida").

## 6. API `/api/v1` (token de API ou sessão)
- `GET /api/v1/conversations?scope=mine` → conversas visíveis (carteira), com `meta.next_cursor`.
- `GET /api/v1/conversations/:id/messages` → mensagens em ordem cronológica, com `meta.before_cursor` para as anteriores.
- `POST /api/v1/conversations/:id/messages` com `{ "body": "…" }` e `Idempotency-Key` → `202` e a mensagem na fila; repetir com a mesma chave devolve a mesma mensagem.
- `PATCH /api/v1/conversations/:id` com `{ "status": "resolved" }`, `{ "assignee_user_id": "<seu id>" }` ou `{ "mark_read": true }`.
- `GET /api/v1/channel-sessions` → só admin (403 para os demais).

## Limitações conhecidas (ficam para a 3b ou depois)
- Transferência entre atendentes, setores, notas internas, respostas rápidas, rodízio e anti-ban: Fase 3b (plano).
- Enviar mídia pela API `/v1` ainda não existe (só pela tela); a API envia texto e "responder a".
- Grupos, status e canais do WhatsApp são ignorados.
- O painel do contato na inbox só aparece em telas largas (≥ 1280 px); em telas menores, use o link do contato.
- Em produção, `WAHA_WEBHOOK_BASE_URL` precisa ser o endereço do app visto pelo container do WAHA (rede interna do Docker), e o WAHA não deve ser exposto à internet.
