# ADR 0012 — WAHA (motor GOWS), adapter de canal e identidade do contato no WhatsApp

- Status: aceito (2026-12-02), Fase 3a

## Contexto
O canal não oficial é o WAHA, gratuito desde a versão 2026.6.1. A documentação foi conferida em 2026-12-02, na versão 2026.11.1.

- **Motores:** WEBJS (padrão, um Chromium por número), NOWEB e GOWS (sem navegador; a documentação o indica para automação estável).
- **Webhooks:** assinados com HMAC-SHA512 do corpo, nos cabeçalhos `X-Webhook-Hmac`, `X-Webhook-Timestamp` e `X-Webhook-Request-Id`. Não há proteção contra replay.
- **Remetente:** o WhatsApp entrega a maioria das mensagens com o remetente como `…@lid` (identificador opaco), não como telefone. `GET /api/{session}/lids/{lid}` às vezes devolve o telefone, às vezes `null`.
- **Mídia:** fica no WAHA por 180 s por padrão (`WHATSAPP_FILES_LIFETIME`) e é servida em `/api/files/…` com `X-Api-Key`.

## Decisão
1. **Imagem `devlikeapro/waha:gows` com versão fixada** (`devlikeapro/waha:gows-2026.11.1`), no `infra/docker-compose.dev.yml`.
   - Um único servidor WAHA atende todas as organizações (multi-sessão).
   - A sessão no WAHA se chama `lfy_<id da channel_session>`.
2. **Credencial do WAHA é da plataforma**, em `WAHA_URL` e `WAHA_API_KEY`, e só no servidor e no worker. Por número, guardamos apenas o **segredo do webhook**, cifrado (`webhook_secret_enc`): o webhook precisa do segredo em claro para validar o HMAC, então hash não serve.
3. **Webhook `POST /api/webhooks/waha/:channelSessionId`:**
   - a organização sai da linha de `channel_sessions`, nunca do corpo;
   - HMAC verificado em tempo constante;
   - a janela de tempo usa o `timestamp` de dentro do corpo, que é assinado (o cabeçalho `X-Webhook-Timestamp` não é): aceito até 10 min no passado, para cobrir as novas tentativas do WAHA, e 1 min no futuro; o replay dentro da janela é barrado pela idempotência do `event_log`;
   - grava em `event_log` com `unique(org, external_id)` e responde 200 rápido; o processamento é do worker.
4. **Adapter `packages/channels`.** Interface `ChannelAdapter { verify, normalize, send, … }` com tipos neutros (`InboundEvent`, `OutboundMessage`). A inbox e o worker só conhecem esses tipos. A Meta Cloud API (Fase 9) é outro adapter.
5. **Identidade do contato no canal: tabela `contact_identities`** (`provider`, `external_id`, como `123@lid` ou `5511…@c.us`).
   - Ao receber de um `@lid`, o worker consulta o telefone no WAHA.
   - Com telefone: liga ao contato que tem aquele telefone (ou cria).
   - Sem telefone: cria o contato só com a identidade e o nome do perfil (`pushName`). A mesclagem da Fase 2 junta depois, e a identidade passa para o contato mantido.
6. **Ordem de envio por número.**
   - Cada mensagem enfileirada gera um job `message.send`.
   - O job trava o número (`pg_advisory_xact_lock`) e envia **a mais antiga** ainda na fila desse número.
   - Assim a ordem é preservada mesmo com o worker processando jobs em paralelo, e o anti-ban da 3b entra no mesmo ponto.
7. **Recebimento serializado por conversa.** O processamento trava pelo par (número, chat). Duas mensagens seguidas de um contato novo não criam dois contatos.
8. **Mídia:**
   - o worker baixa na hora (job próprio) e grava no bucket privado `media`;
   - no compose, o WAHA guarda mídia por 1 h;
   - a URL da mídia que vem no evento é refeita sobre `WAHA_URL`, nunca seguida como veio (evita SSRF).

## Consequências
- O GOWS não tem screenshot nem alguns recursos de chat (fixar, arquivar), que não usamos.
- A troca de motor é uma variável no compose, mas exige parear de novo.
- Contatos sem telefone (só `@lid`) existem e aparecem como "sem telefone" na lista. Campanhas (Fase 8) só alcançam contatos com telefone ou com identidade no canal.
- O segredo do webhook depende da `DATA_ENCRYPTION_KEY`, como o CPF. Trocar a chave sem recifrar obriga a reconectar os números.
