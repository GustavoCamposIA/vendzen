# Fase 3 — WhatsApp e inbox · Plano (3a + 3b)

> Status: **proposta, aguardando aprovação do dono** (2026-12-02).
> Fonte: spec §3 (Atendimento), §4.1, §5 (WhatsApp), §8 item 3; plano §4 (tabelas da Fase 3) e §3 (fluxo do webhook).
> WAHA conferido na documentação oficial em 2026-12-02: versão atual **2026.11.1**, tudo gratuito na imagem pública.

A fase é dividida em duas entregas. Cada uma tem migrations, testes, roteiro manual e fica demonstrável sozinha.

| Entrega | Resultado que dá para mostrar |
|---|---|
| **3a — Canal e inbox** | Parear um número pelo QR, receber mensagem (com mídia) na inbox em menos de 2 s, responder pela tela e ver "entregue/lida". |
| **3b — Operação do atendimento** | Equipe com setores e rodízio, transferência auditada, notas, respostas rápidas, anti-ban com motivo visível, STOP e rate limit da API. |

---

## Decisões que proponho (viram ADRs)

1. **ADR 0011 — Tempo real por SSE do nosso servidor, não pelo Supabase Realtime no navegador.**
   A sessão fica em cookie `HttpOnly` (ADR 0005), então o JavaScript do navegador não tem o token que o Supabase Realtime exige para aplicar a RLS. Em vez de emitir tokens só para isso:
   - O banco dispara `NOTIFY vendzen_events` por trigger (com org, tipo e id; **nunca conteúdo**).
   - Cada processo do app mantém **uma** conexão em `LISTEN` e repassa os sinais por `GET /api/realtime` (Server-Sent Events) apenas aos usuários daquela organização.
   - A tela recarrega o que mudou pelas rotas normais, **com RLS**. O sinal só diz "a conversa X mudou", então mesmo um sinal entregue a mais não vaza dado.
   - O kanban troca o polling de 30 s por esse mesmo canal.
   - Isso desvia da spec ("`postgres_changes` para inbox/kanban"), por isso a ADR.
2. **ADR 0012 — WAHA com o motor GOWS, versão fixada.**
   - Imagem `devlikeapro/waha:gows` fixada em `2026.11.1`.
   - O GOWS roda sem navegador: menos RAM por número do que o WEBJS (o padrão).
   - Tudo passa por um adapter (`packages/channels`: `send`, `normalizeInbound`, `verify`), então trocar de motor ou ligar a Meta Cloud API (Fase 9) não mexe na inbox.
3. **Identidade do contato no WhatsApp (`@lid`).**
   - O WhatsApp passou a mandar a maioria das mensagens de um identificador `@lid`, não do telefone.
   - Nova tabela `contact_identities (org, provider, external_id → contact)`, com `unique(org, provider, external_id)`.
   - Ao receber de um `@lid`, o worker pergunta ao WAHA o telefone (`/lids/{lid}`). Se vier, junta com o contato que tem aquele telefone; se não vier, cria o contato só com a identidade e mescla depois (a mesclagem da Fase 2 já existe).
4. **Anti-ban e rate limit no Postgres, sem Redis (por enquanto).**
   - Os tetos por hora/dia contam o que já está em `messages`, que é exato e sobrevive a restart.
   - O rate limit da API usa uma tabela `unlogged` de janela fixa.
   - Redis entra quando houver mais de uma instância do app ou se a medição mostrar gargalo. Isso evita um container a mais agora.

## Como uma mensagem passa pelo sistema

**Recebida**
1. `POST /api/webhooks/waha/:channelSessionId`: valida `X-Webhook-Hmac` (HMAC-SHA512 do corpo cru) com o segredo **daquela sessão**; é dele que vem a organização, nunca do corpo.
2. A requisição é recusada se o `timestamp` do corpo (assinado) tiver mais de 10 minutos ou estiver mais de 1 minuto no futuro. O replay dentro da janela esbarra na idempotência do `event_log`. O WAHA não protege contra replay; nós protegemos.
3. Grava em `event_log` com `unique(org, external_id)`, onde `external_id` é o tipo do evento mais o id da mensagem. Duplicata (`23505`) responde 200 e não faz mais nada.
4. O trigger cria o job `channel.event` no mesmo commit e o worker acorda pelo NOTIFY.
5. O worker resolve contato e conversa, insere a mensagem e agenda `message.fetch_media` se houver mídia.
   - O WAHA apaga a mídia em 180 s por padrão; no compose isso sobe para 1 h e o job é imediato.
   - A mídia vai para o Storage privado `media/{org}/{conversa}/{mensagem}`.
6. O trigger de `messages` emite o sinal e a inbox recarrega a conversa.

**Enviada**
1. A tela ou a API insere a mensagem com `status='queued'`.
2. O trigger cria o job `message.send` e o worker envia pelo adapter.
3. A mensagem ganha `external_id` e `sent`; os eventos `message.ack` levam a `delivered`, `read` ou `failed`.
4. Na 3b, antes do envio entra o anti-ban. Se a mensagem for retida, fica `held` com `held_reason` e o motivo aparece na conversa.

---

## 3a — Canal e inbox

### Banco (migration `…_whatsapp.sql`)

| Tabela | Essencial |
|---|---|
| `channel_sessions` | provider (`waha`), nome no WAHA, telefone, `status` (espelha o WAHA: `STARTING/SCAN_QR_CODE/WORKING/FAILED/STOPPED`), `health_checked_at`, `credentials_enc`, `webhook_secret_enc` (o webhook precisa do segredo para validar o HMAC, então ele é cifrado em vez de hash), funil/etapa de entrada, `create_lead_on_new_conversation`. Os limites de anti-ban entram na 3b. |
| `contact_identities` | org, contato, provider, external_id (`…@lid` ou `…@c.us`), unique(org, provider, external_id). |
| `conversations` | contato, channel_session, `status` (`open/pending/resolved/closed/archived`, ADR 0004), `assignee_kind` + `assignee_user_id` + `assignee_agent_id` (sem FK até a Fase 4 criar `ai_agents`) com CHECK de coerência, `unread_count`, `last_message_at/preview/direction`, `snooze_until`, `bot_silenced_until`, tags. Unique parcial: uma conversa aberta por contato e número. |
| `messages` | conversa, `direction`, `type` (texto/imagem/áudio/vídeo/documento/figurinha/localização/contato/outro), `body`, `media_path/mime/size/filename`, `status` (`queued/held/sent/delivered/read/failed`), `held_reason`, `error`, `sent_via` (`user/ai_agent/automation/campaign/contact`), `sent_by`, `reply_to_id`, `edited_at`, `revoked_at`, `derived_text`, `external_id` unique(org, channel_session, external_id). Índice (org, conversa, criada_em). |
| `event_log` | org, source, external_id, type, payload, received_at, processed_at, error; unique(org, external_id). |

- Toda tabela: RLS, grants explícitos, trigger de auditoria onde houver mutação humana e fixtures nos dois tenants no `seed.sql`.
- `messages` e `event_log` **não** passam pela auditoria por trigger: o volume é alto e elas já são o próprio registro.
- Visibilidade igual à carteira (ADR 0009): o atendente vê as conversas atribuídas a ele, as sem responsável e as dos contatos da carteira dele. Mensagens herdam a visibilidade da conversa.
- `credentials_enc` e `webhook_secret_enc` nunca recebem grant de SELECT para `authenticated`.

### Infra
- `infra/docker-compose.dev.yml` com o WAHA:
  - `WAHA_API_KEY` (gerada pelo `pnpm env:local`);
  - dashboard desligado;
  - mídia com 1 h de vida;
  - URL do webhook apontando para `host.docker.internal:3000`.
- `pnpm waha:start` / `waha:stop`.
- Bucket `media` privado no `supabase/config`; o download passa por link assinado de 5 min, como os anexos.

### Worker (novos jobs)
- `channel.event` (um job por evento guardado no `event_log`): normaliza, resolve identidade/contato, cria conversa (e o lead na etapa de entrada, se configurado) e insere a mensagem.
  - Também trata edição, revogação e reação.
  - Mensagens de grupo, status e canais são ignoradas nesta fase (a sessão é criada com `ignore`).
- `message.fetch_media`: baixa do WAHA com `X-Api-Key`, valida tamanho e tipo, sobe no Storage.
- `message.send`: envia texto, imagem, documento ou áudio (com `convert` para OGG/Opus) e "responder a". Erro 463/475 do WAHA (número limitado pelo WhatsApp) vira `failed` com motivo legível.
- Os acks (`message.ack`) passam pelo mesmo `channel.event` e só avançam o status (enviada → entregue → lida).
- `channel.status`: espelha `session.status`. Um health-check periódico marca a conexão como "caída" se o WAHA sumir.

### Telas
- **Canais → Conexões** (admin):
  - criar conexão, mostrar o QR (o app busca o QR no WAHA pelo servidor e ele se atualiza pelo SSE);
  - ver status e reconectar;
  - escolher funil e etapa de entrada;
  - desconectar.
- O passo 1 do onboarding ("Conectar WhatsApp") passa a funcionar.
- **Atendimento → Inbox**, em 3 painéis:
  - **lista:** abas Minhas / Sem responsável / Todas, busca, não lidas, filtro por conexão; paginada por cursor;
  - **conversa:** bolhas, mídia (imagem, player de áudio, link de documento), status ✓/✓✓/lida, responder a uma mensagem, editada/apagada, campo de envio com anexo, marcar como lida, resolver/reabrir;
  - **painel do contato:** dados, leads (abrir ou criar lead dali) e tarefas.
- Assumir a conversa = atribuir a si mesmo (a transferência completa fica na 3b).
- Acessível por teclado; nova mensagem é anunciada numa região `aria-live`.

### API `/api/v1`
- `conversations`: GET lista e detalhe; PATCH para status e assumir.
- `conversations/:id/messages`: GET paginado; POST para enviar, idempotente.
- `channel-sessions`: GET, admin.

### Testes
- **Banco:** isolamento nas tabelas novas (automático); a visibilidade de conversa por papel; segredo ilegível para `authenticated`; unique de `event_log` e de `external_id`.
- **Unitários:** normalização dos payloads do WAHA, com exemplos reais da documentação (texto, mídia, `@lid`, `fromMe`, reply, ack, edição, revogação) e validação do HMAC (aceita, assinatura errada, timestamp velho).
- **Worker:** inbound cria contato/conversa/mensagem uma vez só, mesmo com o webhook repetido; mídia vai para o Storage; send com um **WAHA falso** (servidor HTTP de teste) e ack atualizando o status.
- **E2E:** o teste assina um webhook como o WAHA faria, a mensagem aparece na inbox **em menos de 2 s** (o tempo é medido); responder chega ao WAHA falso; axe na inbox e em Conexões.
- O CI não tem WhatsApp. O número real só entra no roteiro manual.

### Pronto quando
`pnpm test`, `test:db` e `test:e2e` passam, e o roteiro manual com o seu número confirma o ciclo completo:
- parear;
- receber texto, foto e áudio;
- responder;
- ver "lida";
- o kanban atualizar sem recarregar.

---

## 3b — Operação do atendimento

### Banco
| Tabela | Essencial |
|---|---|
| `sectors`, `sector_members` | setores por org; membro com papel no setor. |
| `attendant_availability` | online/ausente/offline + capacidade (máximo de conversas abertas). |
| `assignment_events` | conversa, de→para (kind + id), por quem, motivo · append-only. |
| `conversation_notes`, `conversation_drafts` | notas internas (aparecem na conversa, nunca vão ao cliente); rascunho por usuário e conversa. |
| `quick_replies` | atalho `/`, texto com variáveis (`{{contato.nome}}`, `{{atendente.nome}}`), escopo org ou setor. |
| `opt_outs` | org, `phone_hash`, motivo, origem (`stop/manual/campaign`). |
| `api_rate_limits` (unlogged) | janela fixa por token/usuário. |

- `channel_sessions` ganha `hourly_limit`, `daily_limit`, `send_window` (horário e dias, no fuso da org), `warmup_started_at`, `warmup_stage` e `min_interval_ms`/`jitter_ms`.
- `conversations` ganha `sector_id`.
- A ADR 0009 ganha o ramo "do seu setor".

### Regras
- **Distribuição:** conversa nova sem responsável entra no setor padrão da conexão. O rodízio escolhe o atendente online com menos conversas abertas, abaixo da capacidade. Se ninguém estiver disponível, fica na fila com a posição visível.
- **Transferência** para pessoa ou setor, com motivo opcional → `assignment_events`, linha na conversa e auditoria. Ninguém transfere para quem não pode ver a conversa.
- **Anti-ban**, no `message.send`, nesta ordem:
  1. opt-out;
  2. janela de horário;
  3. teto por hora e por dia (contados em `messages`);
  4. aquecimento: teto menor nos primeiros 14 dias, em degraus configuráveis;
  5. intervalo mínimo + jitter por número (o job é reagendado com `run_at`).

  Se a mensagem ficar retida, fica `held` com `held_reason` legível ("Fora do horário de envio: sai às 08:00") e sai sozinha quando puder. Resposta a quem escreveu nas últimas 24 h não sofre o teto de aquecimento, porque o risco de ban está em puxar conversa fria.
- **STOP:** palavras configuráveis ("parar", "sair", "descadastrar", "stop", sem acento e sem diferenciar maiúsculas), só quando a mensagem é **apenas** isso. Gera opt-out, marca o consentimento do contato, avisa na conversa e permite reverter manualmente (auditado).
- **Rate limit da API:** por token e por usuário (429 com `Retry-After`), mais o teto diário do token (pendente desde a Fase 1).
- **Limpeza de mídia** conforme `organizations.media_retention_days` (job diário). A mensagem fica e só a mídia some.

### Telas
- **Configurações → Setores e distribuição**: setores, membros, capacidade, rodízio ligado ou desligado.
- **Configurações → Respostas rápidas**.
- **Conexões**: aba Anti-ban (limites, janela, aquecimento) e uso de hoje.
- **Inbox**:
  - transferir;
  - nota interna;
  - `/` abre as respostas rápidas;
  - rascunho salvo sozinho;
  - adiar (snooze);
  - filtro por setor;
  - selo de "retida" com o motivo;
  - "Disponível/Ausente" no topo.

### API `/api/v1`
`conversations/:id/assign`, `conversations/:id/notes`, `quick-replies`, `sectors`; 429 documentado.

### Testes
- **Banco:** isolamento; visibilidade por setor; `assignment_events` append-only.
- **Unitários:** cada regra do anti-ban (janela atravessando a meia-noite, fuso, degraus do aquecimento, exceção das 24 h); detecção de STOP (positivos e negativos, como "não quero parar agora").
- **Worker:** retida → liberada no horário; teto por hora reagenda; opt-out bloqueia.
- **E2E:** transferência entre atendentes, rodízio, nota interna, resposta rápida, axe.

### Pronto quando
Todos os testes passam e o roteiro manual confirma:
- setores e rodízio entre dois navegadores;
- a mensagem retida com motivo, liberada depois;
- STOP pelo seu celular bloqueando o envio.

---

## Fora da Fase 3 (para não perder)
- Agente de IA, handoff IA→humano, `bot_silenced_until` em uso: **Fase 4**. As colunas já nascem na 3a.
- Transcrição de áudio e OCR (`derived_text`): **Fase 4**, junto com os provedores de IA.
- Agendar envio (`scheduled_messages`), automações e campanhas: **Fases 5 e 8**.
- Meta Cloud API e templates: **Fase 9**. O adapter já fica pronto para ela.
- Grupos do WhatsApp: fora do escopo até alguém pedir.
- Push/PWA e SLA/indicadores: SLA básico na 3b (tempo da primeira resposta na conversa); painéis de indicadores na Fase 8.

## O que preciso de você
1. **Aprovação do plano**, principalmente das decisões 1 (SSE em vez do Realtime no navegador) e 4 (sem Redis por enquanto).
2. **Um número de WhatsApp para o roteiro manual da 3a.** Recomendo um chip secundário: a WAHA é não oficial e o número pode ser banido. Os testes automáticos não precisam dele.
