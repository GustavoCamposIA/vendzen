# Vendzen — convenções para agentes e devs

> **Numa VPS (Linux, em `/opt/vendzen/app`) para instalar ou cuidar do Vendzen em produção?** Este arquivo
> é para quem desenvolve. Use a skill `instalar-vendzen` (instalação do zero) ou `operar-vendzen`
> (atualizar, backup, problemas) e **não** rode os comandos de desenvolvimento abaixo (`pnpm …`).

CRM de vendas multi-tenant com agentes de IA, nativo em WhatsApp. SaaS hospedado pelo dono.
Fonte da verdade: [docs/00-especificacao.md](docs/00-especificacao.md) · plano: [docs/01-plano.md](docs/01-plano.md) · decisões: [docs/adr/](docs/adr/).
Idioma do produto, dos commits e da documentação: **pt-BR**.

## Como trabalhar aqui
- Entregas em **fases** (spec §8). Cada fase: migrations + testes + roteiro manual em `docs/fases/`. Não comece uma fase sem aprovação do dono — exceto as do [roteiro aprovado](docs/02-roteiro.md) (13 a 17), feitas em sequência com commit e push a cada fase verde.
- Mudança de escopo ou de decisão = **ADR nova** em `docs/adr/` (curta: contexto, decisão, consequências).
- Ambíguo? **Pergunte** antes de assumir.
- `apps/web` usa **Next.js 16** (proxy.ts no lugar de middleware, params assíncronos, `forbidden()`). Leia `apps/web/node_modules/next/dist/docs/` antes de usar uma API que não conhece.

## Mapa
```
apps/web            Next.js: telas, /api/v1, server actions, proxy.ts
  src/server/       DAL: session.ts (requireOrg/requireUser), context.ts, api.ts (wrapper REST + rate limit), services/*
apps/worker         processo contínuo da fila `jobs` (importação, CNPJ, WhatsApp: channel.event, message.send, message.fetch_media; rodízio conversation.distribute; media.cleanup; IA: agent.turn, ai.credential_check, ai.trace_cleanup; conhecimento: knowledge.index, media.derive; captação: capture.process; automações: automation.dispatch, automation.run, automation.sweep, automation.cleanup; agenda: booking.sync, booking.remind; LGPD: lgpd.erase, lgpd.export, lgpd.cleanup; avisos: notification.handoff, notification.sweep, notification.cleanup; follow-up: followup.step, followup.sweep; triagem no começo do agent.turn; sentimento: conversation.analyze) — ADR 0003/0008/0014/0017/0018/0022/0023/0024/0032/0033/0035/0036/0038/0044
packages/core       domínio puro: RBAC (can/PERMISSIONS), erros, envelope, crypto, dinheiro, schemas Zod, estado do escritório (officeState), pacotes de agentes, resultados e campanhas (Fase 12), radar e sentimento (Fase 13), catálogo e propostas (Fase 14), metas (Fase 15), habilidades e diferença de versões (Fase 16), protocolo e catálogo do MCP (Fase 17)
packages/db         Kysely: withUser / withOrg / withService, tipos (schema.ts), testes de RLS (test/)
packages/channels   adaptadores de canal: WAHA (cliente HTTP, normalização dos eventos, HMAC do webhook) — ADR 0012; Google Agenda (OAuth, freebusy, evento com Meet) — ADR 0032
packages/ai         camada própria de LLM: protocolos Messages (SDK da Anthropic) e Chat Completions (SDK da OpenAI), presets/capacidades, guarda de rede do personalizado, provedor falso, loop de ferramentas; embeddings e transcrição só OpenAI — ADR 0016/0017/0028
infra/              docker-compose.dev.yml (WAHA local); produção (ADR 0025): docker-compose.prod.yml, Dockerfile, Caddyfile,
                    db/ (migrate.sh, privileges.sql, reset-default-acl.sql), install/update/backup/restore/admin-grant.sh — manual em docs/operacao.md
                    Fase 5d (ADR 0026): lib.sh (compose + imagens por commit), set-env.sh. Instalar = Claude Code + prompt do README (ADR 0029)
                    Fase 9 (ADR 0034): vigia.sh (cron da VPS: verifica e roda o update.sh pedido pela tela; 9b/ADR 0041: mede, apaga e guarda backups), caddy/manutencao.html
.claude/skills/     instalar-vendzen e operar-vendzen: o roteiro do Claude Code na VPS de quem instala
supabase/           migrations SQL, seed.sql (2 tenants × 4 papéis), templates de e-mail, config.jsonc
```

## Regras inegociáveis

### Multi-tenancy
- Toda tabela de negócio tem `organization_id uuid not null` + **RLS habilitada** + políticas com `organization_id = any((select app.user_org_ids())::uuid[])` e `app.has_role(org, 'papel')`.
- Toda tabela nova com `organization_id` precisa de **fixtures nos dois tenants** em `supabase/seed.sql` — o teste de isolamento falha sem isso (de propósito).
- Grants explícitos (`auto_expose_new_tables = false`); colunas sensíveis (`*_hash`, `*_enc`) **nunca** recebem grant de SELECT para `authenticated`.
- Banco só via `@vendzen/db`:
  - `withUser(ctx, fn)` — padrão. Papel `authenticated`, a RLS vale. Em telas/actions use `db(ctx, fn)` de `src/server/context.ts`.
  - `withOrg({ orgId }, fn)` — service role para worker/webhooks. **Filtre `organization_id` em toda query** com o `orgId` recebido.
  - `withService(reason, fn)` — só operações de plataforma que precedem o tenant (resolver token, /admin, MFA).
- `organization_id` vem de **fonte confiável** (sessão, token, segredo do webhook) — **nunca do body**.
- Claims `vzn_org` / `vzn_max_role` só restringem acesso (ADR 0002).

### Autorização
- Todo Server Component/Action começa com `requireOrg(permissão?)`, `requireUser()` ou `requirePlatformAdmin()` (`src/server/session.ts`). Toda rota REST usa `apiRoute({ permission })`.
- Permissões nomeadas em `packages/core/src/rbac.ts` (`PERMISSIONS`). Papéis: `viewer < agent < manager < admin`.
- Ninguém concede papel acima do próprio. Platform admin só por `pnpm admin:grant <email>`.
- IA, automações e tokens obedecem ao mesmo RBAC (o ator é registrado em `actor_kind`).

### API `/api/v1`
- JSON **snake_case**, UUID, datas ISO-8601 UTC, dinheiro em `*_cents` + `currency`.
- Envelope `{ ok: true, data, meta? }` / `{ ok: false, error: { code, message, details?, request_id } }`.
- `X-Request-Id` em toda resposta; `Idempotency-Key` honrado em criações (`idempotent: true`).
- Auth: cookie de sessão (+ `X-Organization-Id` opcional) ou `Authorization: Bearer tok_…`.
- Rate limit (Fase 3b): headers `X-RateLimit-*` em toda resposta; 429 com `Retry-After`.

### Auditoria e dados
- Mutações em tabelas auditadas geram `audit_log` por **trigger** (`app.audit_row`). Ao criar tabela de negócio, adicione o trigger. Eventos sem mutação (login, MFA) → `auditEvent()`.
- `audit_log` é **append-only** (trigger bloqueia UPDATE/DELETE), particionada por mês, retenção de 5 anos.
- Dinheiro: **inteiro em centavos** + moeda. Nunca float.
- Datas: `timestamptz` (UTC) no banco; fuso da organização só na exibição.
- LGPD: anonimizar em vez de apagar; CPF cifrado + hash (blind index). Nunca logar PII — use `logger` + `scrub()`.

### CRM (Fase 2)
- IDs em Zod: `uuidSchema` (`z.guid()`), **não** `z.uuid()` — os ids do seed não são UUID v4 e o `z.uuid()` os recusa.
- Carteira (ADR 0009): atendente vê o que é dele e o que está sem responsável, salvo `organizations.agents_see_all`. Leitor não recebe carteira nem tarefa (trigger `assert_owner_is_member`).
- PII (ADR 0010): CPF em `cpf_enc` (AES-GCM com `DATA_ENCRYPTION_KEY`) + `cpf_hash` (blind index). **Nunca `selectAll()` em `contacts`** (use `CONTACT_COLUMNS`); revelar só por `revealCpf` (audita). Trocar a `DATA_ENCRYPTION_KEY` sem recifrar = perder os CPFs.
- Kanban: o `rank` é calculado no servidor a partir dos vizinhos (`prev_id`/`next_id`); o cliente nunca manda rank. Perda exige `lost_reason_id`.
- Dinheiro na API sai como inteiro em `*_cents` (o `apiRoute` converte o bigint que o driver entrega como string).

### WhatsApp e tempo real (Fase 3a)
- WAHA é da plataforma (`WAHA_URL`/`WAHA_API_KEY`, só servidor e worker). Cada conexão tem o próprio segredo de webhook, cifrado em `webhook_secret_enc` (`deriveSecretKeys`). ADR 0012.
- Webhook `/api/webhooks/waha/[channelSessionId]`: valida o HMAC do corpo cru, confere a sessão, grava no `event_log` e responde. **Nada de processamento na rota**: o trigger cria o job `channel.event`.
- O worker nunca segue a URL de mídia do evento: usa só o caminho `/api/files/…` sobre o `WAHA_URL` (anti-SSRF).
- Enviar = inserir mensagem `out/queued` (RLS: `sent_by = auth.uid()`); o worker envia um por vez por número (`pg_advisory_xact_lock`), sempre a mais antiga da fila.
- Reagir e apagar para todos (menu do botão direito) chamam o WAHA direto da action, sem fila (ADR 0021): RLS confirma o acesso, grava por `asOrg`. Apagar = só a nossa, até 60 h (`canRevokeMessage`), por quem enviou ou gerente; audita `messages.revoked`.
- Status, telefone e segredo da conexão não são graváveis por `authenticated`: mudam por `asOrg` depois de a RLS confirmar o acesso.
- Tempo real (ADR 0011): triggers fazem `pg_notify('vendzen_events')` **só com ids**; telas usam `<RealtimeRefresh kinds={[...]}>` / `useRealtime` de `src/components/realtime.tsx` e recarregam pelo servidor. Nunca mande conteúdo no sinal.

### Operação do atendimento (Fase 3b)
- Setores (ADR 0013): a RLS de `conversations` usa `app.conversation_visible_v2` — atendente vê as dele, as sem responsável sem setor ou do setor dele, todas as do setor que supervisiona e as dos contatos da carteira. Gerente vê tudo.
- Trocar responsável/setor **só** pela RPC `public.assign_conversation` (`assignConversation` no serviço): ela valida e grava `assignment_events` (append-only) com o motivo. Nunca `update conversations set assignee_*` direto.
- Rodízio = job `conversation.distribute` (trigger enfileira; worker escolhe o Disponível com menos abertas abaixo da capacidade). Status de outra pessoa e capacidade só gerente muda (`availability_guard`).
- Anti-ban (ADR 0014) roda no `message.send`, regras puras em `@vendzen/core` (`evaluateChannel`, `warmupHold`). Retida = `status='held'` + `held_reason` legível; o job reagenda com `RescheduleError` (sem gastar tentativa). Um job por mensagem na fila/retida.
- STOP/opt-out: `opt_outs.address_hash` = `blindIndex(piiKeys, 'whatsapp', telefone canônico ou chatId)` via `optOutAddresses()`. Nunca grave o telefone em claro. Reverter é do gerente.
- Notas internas (`conversation_notes`) nunca vão ao cliente; o rascunho (`conversation_drafts`) é por pessoa e some ao enviar.
- Rate limit da API em `api_rate_limits` (unlogged) via `app.hit_rate_limit` (só service role): 120/min por token, 300/min por usuário + `daily_request_limit` do token → 429 `rate_limited` com `Retry-After`.

### Agente de IA (Fase 4a)
- Chave **por empresa** (ADR 0016): `ai_provider_credentials.api_key_enc` cifrada com `integrationSecretKeys`, nunca com grant de SELECT; só admin cadastra. Finalidade `conversa` em `ai_purpose_bindings`. Sem chave da plataforma. Modelo padrão `DEFAULT_AI_MODEL` (`claude-sonnet-5-5`).
- Provedores (ADR 0028): presets em `AI_PRESETS` (`@vendzen/core`, `ia-provedores.ts`), dois protocolos em `@vendzen/ai` — Messages (`anthropic`, `aisa`, personalizado "compatível com Anthropic") e Chat Completions (`openai`, `gemini`, intermediários OpenRouter/DeepSeek/Groq/Mistral/xAI e personalizado "compatível com OpenAI"). Intermediário e personalizado = `provider='custom'` com `preset`, `base_url` (https) e `api_protocol`; o worker grava `model_ids`. O que cada um aceita (strict, esforço, imagem, PDF, `system` no meio) vem de `caps`: nunca `if (provider === …)` no adaptador. Várias chaves por empresa, uma em uso na conversa (`selectCredential`). Falta de crédito = erro `billing`: não tenta de novo, passa para humano e alerta.
- Endereço do personalizado **nunca interno**: `assertPublicEndpoint` ao salvar e `guardedFetch` (DNS conferido na conexão, sem redirecionamento) como `fetch` do SDK a cada chamada. Testes trocam a rede só por `setAiFetchForTests` (NODE_ENV=test). `custom` não tem preço: custo 0, "não medido", fora do orçamento.
- Provedor só por `@vendzen/ai` (`providerFor(credencial, chave)`, `runToolLoop`); nunca `new Anthropic()`/`new OpenAI()` fora do pacote. Modelo do agente é texto livre (catálogo do preset + "outro modelo"); preço por modelo **pedido**, não o que a resposta devolve (a OpenAI devolve o id com data). O provedor `fake` (seed, testes, E2E) é recusado em produção; só o E2E o libera, com `VENDZEN_ALLOW_FAKE_AI=1` no `playwright.config.ts` (nunca no compose).
- Turno = job `agent.turn` (debounce pelo `run_at`, um por conversa), nunca na rota do webhook (ADR 0018). Ações do agente rodam em `withOrg` com `actorKind: 'ai_agent'`. Comparar horários de mensagem **no SQL** (µs), não com `Date` do JS.
- Versão publicada do agente é **imutável** (trigger); mudar prompt = novo rascunho + publicar. Toda resposta passa por `checkReply` (guardrails) e grava `before_send_traces`; reprovou → passa para humano, não envia.
- Conversa com a IA = `assignee_kind='ai_agent'` + `assignee_agent_id`. Assumir/devolver **só** pelas RPCs `take_over_conversation` / `return_conversation_to_ai`; passar para humano = `handoff()` do worker (caso em `agent_cases`, bot silenciado). `contacts.force_human` = IA nunca responde.
- Custo em **micro-dólares** inteiros (`*_usd_micros`, `costMicros` com BigInt) por `llm_calls`; orçamento em `ai_budgets` (centavos de dólar), mês no fuso da organização (`monthPeriod`); estouro com parada → `budget_blocked` + handoff + `ai_alerts` (ADR 0019). Traces somem em 90 dias.
- Recusa (`refusal`) ou `max_tokens` → passa para humano (sem fallback de modelo).
- Resposta = um balão por parágrafo (`splitBubbles`, até 4); "respostas por hora" conta turnos, não balões. Persona livre (nome e cargo da empresa), mas o piso em `PLATFORM_RULES` fica: perguntado com sinceridade, nunca nega ser assistente virtual (ADR 0031).

### Visual das telas (ADR 0037)
- Cabeçalho **só** por `PageHeader`: ícone e grupo vêm do `NAV` (`navMatch`, `nav-icons.ts`). Tela fora da barra que pertence a outra → `EXTRA_ROUTES` em `nav.ts`.
- Superfícies prontas em `components/surfaces.tsx`: filtros com `FILTER_BAR_CLASS`, números com `StatCard`, tabela solta em `TableCard` (ou `Card`), abas por endereço com `SegmentedLinks` ou o botão `tab`/`tabActive`, iniciais com `Initials`. Estado vazio = `EmptyState` com `icon`.
- Sombras e brilho do fundo em token (`shadow-card`, `shadow-card-hover`, `shadow-field`, `.bg-dots`). Nada de cor fixa: selo verde = `Badge variant="success"`.
- Agenda: contas do calendário **só** em `src/lib/calendar.ts` (puras, testadas); visões em `components/agenda/calendar-views.tsx`.

### Escritório dos agentes (Fase 7)
- `/ia/escritorio` (ADR 0030): só leitura, permissão `ai.runs.view`, sem migration. Estado de cada agente **só** pela regra pura `officeState` (`@vendzen/core`, `escritorio.ts`); a tela desenha o que sai dela e recarrega no `until`. Execuções de teste (`is_test`) nunca contam.
- Dados por `getAgentOffice` (`server/services/office.ts`, `withUser`; a chave de conversa só com status/preset via `asOrg`). Tempo real pelos sinais existentes (`ai_run`, `ai_alert`, `conversation`).
- Pixel art desenhada no código (`components/ai/office/sprites.ts`, canvas 64×48 + `image-rendering: pixelated`): nada de imagem de terceiros; cores da marca pelas variáveis do tema; canvas `aria-hidden`, o estado em texto fica no botão da sala; parado com `prefers-reduced-motion`.

### Agenda (Fase 8a)
- ADR 0032. Tabelas `calendar_connections`, `booking_event_types`, `availability_schedules` (semana + `overrides` jsonb), `bookings`. Permissões `calendar.view` (leitor), `calendar.own` (atendente), `calendar.manage` (gerente: agenda dos outros).
- Horário dobrado é barrado pelo banco (`bookings_no_overlap`, `exclude using gist`, erro 23P01 → mensagem amigável). Mesmo assim, marcar = advisory lock `agendar:{dono}` + `isSlotFree` de novo. Horários livres **só** por `computeSlots` (`@vendzen/core`, `agenda.ts`).
- Gravar reunião (insert, status, horário) dispara `booking.sync` por trigger; o `booking_before_write` define quem atende, o retrato do tipo e o `notify_pending`. O worker faz, nesta ordem: CRM (`findContact` da captação, nunca duplica) → Google → e-mails. Nada de Google ou e-mail na rota/action.
- Google: só por `GoogleCalendarClient` de `@vendzen/channels`. Id do evento = `googleEventIdFor(bookingId)` (409 → PATCH), Meet com `requestId` = id, `sendUpdates=none` (o convite é o nosso e-mail com `.ics`). Token em `refresh_token_enc` (`integrationSecretKeys`, sem grant de SELECT); revogado → conexão `erro`. `state` do OAuth assinado com `APP_SECRET` e conferido contra a sessão.
- Página pública `/agendar/{empresa}/{tipo}` e link `/reuniao/{id}?t=` (sem login, em `PUBLIC_PREFIXES`): empresa por `withService`, o resto em `withOrg`; rate limit por IP, isca `_hp`, tempo mínimo `_t`, até 3 futuras por e-mail. O `t` é `bookingManageToken` (HMAC, sem coluna); conferir com `safeEqual`. Freebusy com 4 s de limite e sem derrubar a página.
- E-mail da agenda sai **só do worker** (`apps/worker/src/mail.ts`); testes trocam o transporte por `setMailForTests`.
- App OAuth do Google (Fase 8c, ADR 0039): platform admin cola em **Admin → Integrações** (`/admin/integracoes`); tabela de plataforma `platform_integrations` (`client_secret_enc` com `integrationSecretKeys`, sem grant, `withService`). Salvar testa antes (`checkCredentials`, regra `googleSaveDecision` em `@vendzen/core`, `integracoes.ts`). Credencial **só** por `googleClient()` (assíncrono) → `resolveGoogleCredentials` de `@vendzen/db`: a da tela vale mais que o `.env`; o web lê a cada uso, o worker guarda 60 s. Nunca `env().GOOGLE_CLIENT_ID` direto.

### Agenda com IA e WhatsApp (Fase 8b)
- ADR 0033. Tipo de reunião do agente em `ai_agent_versions.booking_event_type_id` (imutável publicada, no rascunho como as fontes: `setAgentBookingType`). Quem cria rascunho copia o tipo **e** as fontes.
- Ferramentas `ver_horarios`/`agendar_reuniao` só com tipo ativo (`enabledTools(..., { booking })`). Carregar tipo/semana/ocupado **só** por `loadEventType`/`eventTypeSlotInputs`/`lockAgenda` de `@vendzen/db` (web e worker iguais); horário só de `computeSlots`. O agente devolve o ISO que `ver_horarios` mostrou; marcar trava a agenda, confere com `isSlotFree` e grava `source='ai_agent'` com o contato da conversa. Com agenda, o host do `APP_URL` passa nos guardrails (`withAgendaHost`).
- WhatsApp para contato fora do turno (agenda, automação) **só** por `queueWhatsappToContact` (`apps/worker/src/jobs/outbound.ts`): `out/queued`, `sent_via='automation'`, opt-out conferido, número da conversa mais recente. Aviso da reunião sai junto com o `notify_pending` (depois do Google: leva o Meet).
- Lembrete = job `booking.remind` criado pelo `booking_enqueue_sync` (1 dia e 1 h antes, dedupe com o epoch do início); o job confere status, início e flags do tipo (`whatsapp_notices`, `remind_day_before`, `remind_hour_before`) e não apaga job velho.
- Gatilhos `booking.scheduled|cancelled|no_show` por trigger (`booking_domain_events`); "agendada" sai quando a reunião ganha contato. Linha do tempo do lead por trigger (`booking_*` em `lead_activities`).
- Só pelo agente (Fase 8d, ADR 0040): `booking_event_types.public_page` desligada = página pública 404 (`onPublicPage` em `public-booking.ts`), agente sem link (`pageUrl` null) e link do e-mail só cancela (remarcar 409; textos por `bookingManageLine`/`bookingManageAction`). O agente remarca por `remarcar_reuniao` (`rescheduleForContact`: `lockAgenda` + `isSlotFree` ignorando a própria). Antes de marcar/remarcar ele repete dia, data, horário e fuso e espera o sim (contexto do turno).

### Atualizações pela tela (Fase 9)
- ADR 0034. **Admin → Atualizações** (`/admin/atualizacoes`, só platform admin) e "Atualização disponível" na barra lateral. Sem atualização automática nem e-mail.
- O app **só** grava pedido em `platform_update_requests` (o tipo `verificar`/`atualizar`, sem parâmetro; um aberto por vez) e lê `platform_update_state`. Tabelas da plataforma: RLS sem grant para `authenticated`, acesso por `withService`. Regras dos botões **só** por `updateStatus` (`@vendzen/core`, `atualizacoes.ts`); a action revalida.
- Quem roda é o `infra/vigia.sh` (cron da VPS a cada minuto, como root, `flock`): nunca o app, nunca Docker/git de dentro do contêiner. Versão = sempre `@{upstream}`; nada do banco vira comando; valores no psql só como `-v nome=valor` → `:'nome'`.
- Etapas pelo `progress` do `lib.sh` (`::vendzen-etapa`, só com `VENDZEN_PROGRESS=1`). Mudou as etapas do `update.sh`? Atualize `UPDATE_STEPS` e o vigia juntos. Script novo do vigia passa no `shellcheck` e no teste `packages/db/test/atualizacoes.test.ts` (trocas `VIGIA_*`).
- Caddy mostra `infra/caddy/manutencao.html` (502/503/504) e JSON `unavailable` em `/api`. Mudou o `Caddyfile` sem mudar o serviço no compose? O Caddy não é recriado: avise na doc (`vzn restart caddy`).

### Backups pela tela (Fase 9b)
- ADR 0041. **Admin → Backups** (`/admin/backups`, só platform admin): disco, lista com tamanho e "libera se apagar", apagar selecionados e **Guardar** (vai para `backups/kept`, fora da rotação do `backup.sh`).
- O app **só** lê `platform_backup_state` (o vigia grava) e insere em `platform_backup_requests` (tipo + caminho `daily|weekly|kept/vendzen-AAAAMMDD-HHMMSS`, check na tabela; um aberto por backup). Regras **só** por `@vendzen/core` (`backups.ts`: `protectedBackups`, `backupBlocked`, `selectionFreesBytes`); a action revalida.
- Quem apaga/guarda/mede é o `vigia.sh --backups` (processo à parte a cada giro): confere o formato **e** que a pasta existe, nunca apaga o mais novo nem o completo mais novo e repete as regras do core em bash (mudou uma, muda a outra). Trava `/run/vendzen-backups.lock` dividida com o `backup.sh`. Semanal = `cp -al` do diário: "libera" conta só arquivos de link único.

### Avisos para a equipe (Fase 10a)
- ADR 0035. Sino no topo (`NotificationBell`), tela `/avisos` e **Minha conta → Avisos** (`/conta/avisos`). Sem permissão própria: todo membro tem avisos.
- Aviso nasce **só** por `app.notify(...)` (ou `app.notify_managers`) em trigger ou worker: respeita o tipo desligado, o "não repetir" em 10 min e a `dedupe_key`. Nunca `insert into notifications` direto; `authenticated` só lê os próprios e grava `read_at`.
- Tipos em `NOTIFICATION_KINDS` (`@vendzen/core`, `avisos.ts`). Tipo novo = check da tabela + core + ícone (`notification-icon.tsx`) + `MUTABLE_NOTIFICATION_KINDS`/check de `muted_kinds` se desligar. Aviso de automação (`notify_team`) é forçado (não desliga). O texto leva só o primeiro nome do contato (`app.first_name`).
- Tempo real: sinal `notification` com `user`; a rota `/api/realtime` só entrega ao destinatário. Nada de texto no sinal.
- Jobs: `notification.handoff` (2 min depois do `agent_cases`, só se ninguém pegou), `notification.sweep` (tarefas, a cada minuto), `notification.cleanup` (diário: lidos 90 dias, todos 180). Avisos **não** são auditados; preferências sim.
- LGPD: `app.erase_contact` é um invólucro (avisos → "[apagado – LGPD]") que chama `app.erase_contact_agenda`. Próxima mudança no apagamento segue o padrão: renomeia a atual e embrulha.

### Follow-up (Fase 10b)
- ADR 0036. **IA → Follow-ups** (`/ia/follow-ups`, `followups.manage`); painel da conversa e filtro "Em follow-up" (`followups.enroll`, atendente, só nas conversas que já vê).
- Fluxo validado **só** por `followupFlowSchema` (`@vendzen/core`, `follow-up.ts`); nasce `pausado` (RLS), ativar grava `reviewed_by/at`, pausar para as inscrições. Entradas: `silencio` (sweep), `etapa` (trigger), `manual` (RPC/automação).
- Inscrever **só** por `app.followup_enroll` (confere `app.followup_block_reason`: já escreveu, sem STOP, não bloqueado/anonimizado, um ativo por contato, 30 dias por fluxo). Pela tela/API **só** as RPCs `start_followup`/`stop_followup` (erro `followup_blocked` → 409). Nunca `insert into followup_enrollments` direto.
- Parar é **por trigger** no mesmo commit (resposta, equipe em fluxo de silêncio, STOP, contato, lead ganho/perdido, saiu da etapa, fluxo pausado) com `stop_reason`. O worker reconfere com `followupStopReason` antes de cada passo.
- Envio = job `followup.step` (`followup.step:{inscrição}:{passo}`, criado pelo trigger da inscrição): data por `followupDueAt` (janela, fuso, `smart_time`), texto por `queueWhatsappToContact`, recibo em `followup_steps_sent`. 24 h depois do último passo → `concluido` + `end_action`. 10 falhas → `pausado_por_erro` + aviso aos gerentes.
- Passo da IA = `ai_agent_runs.kind='follow_up'`, mesmas checagens do turno (chave, orçamento, `checkReply`, traces); prompt `[PLATFORM_RULES, empresa, FOLLOWUP_TURN_RULES]`, até 2 balões, única ferramenta `encerrar_follow_up`. Reprovou → para e avisa; nunca texto genérico.
- A resposta não muda o dono da conversa (na da IA, a IA segue). Aviso `followup` para o atendente ou o dono do contato. Gatilhos `followup.replied|finished` e ações `followup_start` (só fluxo manual) / `followup_stop` nas automações.
- LGPD: `app.erase_contact` embrulha `erase_contact_avisos` (padrão do 10a); motivo nas atividades do lead vai na chave `note`.

### Agentes em equipe (Fase 11)
- ADR 0038. Equipe em `ai_agent_versions.transfer_agent_ids` (imutável publicada; trigger recusa o próprio agente, repetido e outra empresa). Quem cria rascunho copia equipe **e** fontes **e** tipo de reunião **e** habilidades (Fase 16). O que os colegas leem é o `description` ("O que este agente atende").
- Ferramenta `transferir_para_agente` só com colega ativo e publicado (`loadAgentTeam` de `@vendzen/db`, `enabledTools(..., { team })`, definição por `teamToolDefinition`). Passagem invisível: o texto de quem passou fica no trace (`texto_descartado`), a execução termina `transferred`.
- Trocar de agente **só** por `app.transfer_to_agent` (service role; confere o dono, colega ativo, `force_human`) e grava `agent_transfers`. Nunca `update conversations set assignee_agent_id` no worker. O colega responde no mesmo job (`RescheduleError(agora)`), às mesmas mensagens pendentes, com `arrivalContext` no contexto.
- Laço **só** por `transferGuard` (`@vendzen/core`, `equipe.ts`): 3 em 24 h e nada de devolver em 30 min → humano com `TRANSFER_LOOP_REASON`. O `complete()` reconfere com o banco.
- LGPD: `app.erase_contact` embrulha `erase_contact_followup` (motivo e resumo das passagens).
- Triagem (11b): `ai_routers` + `ai_router_members` (2–20) + `ai_router_decisions` (só o worker grava; lidas com `ai.runs.view`). Número com agente **ou** triagem (check `num_nonnulls`); ligar um tira o outro (`setChannelAgent`/`setChannelRouter`).
- Conversa nova num número com triagem nasce com o **reserva** + `routing_router_id` (só o worker grava; o trigger limpa ao sair da IA ou trocar de agente). A decisão roda no começo do `agent.turn` por `routeIfPending` (`jobs/agent-routing.ts`): chamada curta fora da transação, regras **só** por `routerPrompt`/`parseRouterVerdict`/`routerNextStep` (`@vendzen/core`, `triagem.ts`), troca por `app.transfer_to_agent` (motivo "Triagem: …", ator `system`). Falha ou "não sei" = o reserva responde (até 3 tentativas). Custo em `llm_calls`, ligado à execução por `linkRouting`.
- `return_conversation_to_ai` sem agente: com triagem ativa no número, volta para o reserva com a marca. LGPD: `app.erase_contact` embrulha `erase_contact_passagens` (motivo das decisões).

### Modo agência para clínicas (Fase 12)
- ADR 0043. A agência é o platform admin; cada clínica é uma empresa. Nicho por **pacote** (dado em `@vendzen/core`, `modelos-agentes.ts`: `AGENT_PACKAGES`, `buildInstallPlan`), nunca `if (nicho)` no código. Mudou um pacote = sobe a `version` + teste.
- Hub (`/ia/hub`, `installPackage` em `server/services/agent-packages.ts`): uma transação grava FAQ, tipos de consulta, agentes + versões (rascunho), triagem e follow-ups (pausados), depois liga `organizations.health_rules` por `asOrg` e registra `agent_package_installs`. Agente de modelo guarda `template_key`/`template_version` (chave só na criação); modelo novo vira **rascunho**, nunca troca o publicado.
- Piso de saúde: prompt **só** por `agentSystemPrompt` (`PLATFORM_RULES` → `HEALTH_RULES` se `health_rules` → empresa) e guardrails com `withHealthTerms`, no turno, no follow-up e no teste da tela. A empresa não grava `health_rules`; o console da plataforma liga/desliga.
- Agenda que se recupera: `bookings.confirmed_at` (equipe por `confirmBooking`, agente por `confirmar_presenca` → `confirmForContact`, nota pelo GUC `app.booking_note`); remarcar limpa (trigger). Follow-up com entrada `agenda` (`nao_compareceu`/`cancelada` pelo cliente) inscreve **por trigger** (`app.followup_on_booking`); reunião nova para a inscrição.
- Resultados (`/analise/resultados`, `reports.view`): somas em `server/services/results.ts` com `organization_id` explícito; contas **só** em `resultados.ts` do core. Link do cliente `/relatorio/{org}/{mes}?e=&t=` (`reportShareToken`, `safeEqual`, 30 dias, em `PUBLIC_PREFIXES`): sem nome de contato e sem custo da IA.
- Console (`/admin/clientes`, `server/services/agency.ts`, `withService`, só números). "Entrar como suporte" = virar membro admin, auditado; a Equipe mostra o selo "Agência". Marca da instalação **só** por `getBrand()`/`brandName()` (`server/services/branding.ts`): nada de "Vendzen" fixo em tela nova.
- Campanhas (`/analise/campanhas`, `campaigns.manage`): `contacts.campaign_id` **só por trigger** (primeiro toque, nunca sobrescreve): UTM da captação/lead ou `#codigo` na mensagem que abre o contato (sem outra dele nas 12 h). Contas em `campanhas.ts` do core.

### Memória, sentimento e radar (Fase 13)
- ADR 0044. Memória = fatos curtos em `contact_memories` (RLS pela visibilidade do contato; apaga quem escreveu ou gerente). O agente grava **só** pela ferramenta `lembrar` (`remember` no worker: `sameMemory` não repete, passou de `MEMORY_AI_LIMIT` sai a mais antiga do agente); as `MEMORY_CONTEXT_LIMIT` mais novas entram no contexto do turno e do follow-up por `contactMemories`.
- Sentimento é opcional (`organizations.sentiment_enabled`, só admin). Trigger `message_sentiment` → job `conversation.analyze` 10 min depois da última do cliente; chamada curta como a triagem (`sentimentPrompt`/`parseSentiment`), custo em `llm_calls`. `conversations.sentiment*` **só o worker** grava.
- Radar (`/atendimento/radar`, `inbox.read`): regras **só** em `radar.ts` do core (`radarSignals`, `radarScore`); o serviço lê com `withUser`.
- LGPD: `app.erase_contact` embrulha `erase_contact_triagem` (memória e motivo do sentimento).

### Catálogo e propostas (Fase 14)
- ADR 0045. `catalog_items` (todos leem, `catalog.manage` edita), `proposals` + `proposal_items` (vê quem vê o contato; `proposals.write` cria). O item **copia** descrição e preço do catálogo.
- Número, subtotal, total e status **só pelo banco** (triggers `proposal_number`, `proposal_items_total`, `proposal_guard`): fora do rascunho nada muda; status rascunho → enviada → aceita/recusada/expirada (enviada → rascunho para editar). A tela nunca grava total nem status inicial.
- Regras dos botões e da validade **só** em `propostas.ts` do core (`proposalActions`, `proposalEffectiveStatus`). PDF **só** por `renderProposalPdf` (`server/pdf/proposal-pdf.ts`, `pdf-lib`, texto por `pdfSafeText`).
- Enviar = `sendMessage` da inbox com o PDF anexado (fila, anti-ban, STOP). Link do cliente `/proposta/{id}?t=` (`proposalViewToken`, `safeEqual`, em `PUBLIC_PREFIXES`); decidir por `decidePublicProposal` (rate limit por IP).
- Aviso `proposta` e linha do tempo `proposal_*` por trigger. Agente: ferramenta `ver_catalogo` (só ativos, busca por `app.search_norm`). LGPD: `app.erase_contact` embrulha `erase_contact_memoria`.

### Metas e desempenho (Fase 15)
- ADR 0046. `team_goals` (mês `AAAA-MM`, métrica, alvo; equipe = `user_id` nulo). Só gerente grava (`goals.manage`); RLS: todos leem as da equipe, cada um as próprias, gerente todas. Uma por métrica/pessoa/mês; leitor não tem meta.
- Números **só** por `server/services/performance.ts` (somas das tabelas existentes, `asOrg` + `organization_id` explícito, só números). Quem recebe o crédito de cada métrica está no ADR; mudou a regra, muda o ADR e o `help` de `GOAL_METRIC_INFO`.
- Ritmo, validação e CSV **só** em `metas.ts` do core (`monthElapsed`, `goalProgress`, `goalInputSchema`, `performanceCsv`). Início mostra a meta da pessoa e as da equipe, nunca as dos colegas.

### Versões e habilidades (Fase 16)
- ADR 0047. Publicar/voltar = `update ai_agents set published_version_id` (serviço `publishVersion`, motivo no GUC `app.publish_reason`); o histórico `ai_agent_publications` nasce **só por trigger** (append-only). "Copiar para o rascunho" = `copyVersionToDraft`.
- Habilidades em `ai_skills` (gerente); a versão guarda `skill_ids` (imutável publicada, ordem = prompt). **Quem cria rascunho copia fontes, agenda, equipe e habilidades.** Texto vivo (editar muda todos); em uso não se apaga (hint `skill_in_use`).
- Prompt **só** por `agentSystemPrompt({ …, skills })` com `loadAgentSkills` (`@vendzen/db`) no turno, no follow-up e no teste. Diferença entre versões **só** por `versionChanges`/`lineDiff` do core (`habilidades.ts`).

### Servidor MCP (Fase 17)
- ADR 0048. `POST /api/mcp`: JSON-RPC sem sessão e sem SSE (`initialize`, `ping`, `tools/list`, `tools/call`). **Só** `Bearer tok_…` (`authenticateToken`; cookie não vale), `Origin` de outro site = 403, mesmo rate limit da API.
- Ferramenta nova = linha em `MCP_TOOLS` (`@vendzen/core`, `mcp.ts`, com a permissão da rota REST equivalente) + argumentos e execução em `server/mcp/tools.ts` chamando **o serviço existente** (nunca SQL próprio, nunca `withOrg`). Nome em português, snake_case.
- Erro de argumento/regra volta como resultado `isError: true`; método desconhecido ou sem permissão = erro JSON-RPC.

### Conhecimento e mídia (Fase 4b)
- Fontes em `ai_knowledge_sources` (texto/arquivo/url/faq), trechos em `ai_chunks` (`vector(1536)` + `tsv` português). Só o worker grava trechos e status; a tela muda conteúdo e o trigger sobe a `revision` e enfileira `knowledge.index` (ADR 0017).
- Indexar troca os trechos **de uma vez** conferindo a `revision` (mudou no meio → `RescheduleError`); mesmo `content_hash` não reindexa. Cortar com `chunkText` de `@vendzen/core`.
- Busca **só** pela função `public.search_knowledge` (RRF vetor + texto). Sem chave de embedding a busca é só por texto (nunca falha por falta de chave). No worker filtre pela org recebida.
- Embeddings e transcrição: provedor `openai` da **empresa** (finalidades `embedding`/`transcricao`), por `embeddingProviderFor`/`transcriptionProviderFor` de `@vendzen/ai`. A chave da OpenAI também pode conversar (ADR 0028). Imagem/PDF do cliente: `readMedia` pela finalidade `leitura_midia` ou `conversa`, com o `mediaModel` do preset (no personalizado, o modelo do agente) e só se o preset lê o formato.
- Fontes do agente ficam em `ai_agent_versions.knowledge_source_ids` (imutável depois de publicada). A ferramenta `buscar_conhecimento` só entra com fonte pronta (`enabledTools`).
- Mídia do cliente → `messages.derived_text` (job `media.derive` por trigger). O turno espera até 45 s da mensagem enquanto o download/leitura está na fila. Custo em `llm_calls` (áudio por minuto em `audio_seconds`) e no orçamento.
- URL de fonte: só por `fetchPublicPage` do worker (DNS checado contra IP privado, 3 redirecionamentos, 2 MB, 15 s). Nunca `fetch()` direto de URL do usuário.
- Apagar os dados do titular é só por solicitação LGPD aprovada (Fase 5c): `app.erase_contact` limpa `derived_text`, `knowledge_searches` e traces junto.

### Captação e automações (Fase 5)
- Captação (ADR 0022): `POST /api/capture/{token}` público. Só o hash do token (`token_hash`) e os 4 últimos; a URL aparece uma vez. A rota só valida (64 KB, rate limit, HMAC opcional) e grava `event_log` `source='capture'` + `webhook_lead_captures`; o trigger cria `capture.process`. Nunca processe na rota.
- O worker acha o contato por telefone canônico/e-mail (nunca duplica), cria/reaproveita o lead na etapa da fonte e grava o consentimento em `contacts.consent.captacao`. Fontes e recebimentos só de gerente (PII fora da carteira).
- Automações (ADR 0023): eventos de domínio **por trigger** (`app.emit_domain_event`, só ids, só se houver regra ativa do gatilho). Gatilho novo = trigger que chama `emit_domain_event`, nunca evento gravado pela app.
- Execução: `automation_runs` `unique(rule_id, event_id)`, uma transação por passo, recibo em `automation_run_steps`. Ações em `withOrg` com `actAs` (`actor_kind='automation'`, `actor_id`=regra, `app.automation_depth`+1); profundidade ≥ 3 para a cadeia.
- Regra nova nasce `pausada` (RLS); ativar grava revisão; 20 falhas seguidas → `pausada_por_erro`. Editar ativa mantém ativa (auditada).
- WhatsApp de automação = mensagem `out/queued` com `sent_via='automation'` (anti-ban/STOP valem); opt-out → passo `pulada`. Webhook externo só por `safeRequest` (SSRF), assinado `t=…,v1=…`.
- `created_by` de tarefa criada por IA/automação/token = `app.actor_user_id_now()` (null fora de usuário): FK de `auth.users`.

### LGPD e produção (Fase 5c)
- Solicitação do titular (ADR 0024): `lgpd_requests` (exportar/apagar/corrigir), só gerente (`lgpd.manage`). Decidir **só** pela RPC `decide_lgpd_request` (enfileira `lgpd.erase`/`lgpd.export` no mesmo commit); `corrigir` conclui por `complete_lgpd_request`. Nada se apaga sem aprovação; `POST /contacts/:id/anonymize` só registra (202).
- Apagar = `app.erase_contact(org, contato)` no worker (Storage antes, recibo em `result`). Tabela nova com dado do contato **entra na cascata** e no teste que varre todas as colunas de texto/jsonb (`packages/db/test/lgpd.test.ts`). `audit_log` fica (em modo apagamento grava só "[apagado – LGPD]"); `opt_outs` fica.
- Exportação: ZIP no bucket `lgpd-exports`, 7 dias, URL assinada de 5 min por clique, download auditado. `export_path` sem grant de SELECT: a tela usa `export_expires_at`.
- Produção (ADR 0025): o compose não tem Kong nem CLI; `infra/db/migrate.sh` aplica `supabase/migrations` (seed nunca). **Migration compatível com o código anterior** (o `update.sh` volta imagens, não migrations). Grant novo vale igual em prod: o smoke test compara grants/RLS com o dev.
- Sites extras (ADR 0042): o Caddy importa `/opt/vendzen/caddy-sites/*.caddy` e entra na rede `vendzen_edge`; outro projeto da VPS (ex.: Clientes no Zap) liga só o Caddy dele ali. Nunca editar o `Caddyfile` na VPS.
- Grant por coluna: coluna nova que a tela **insere** precisa de `grant insert (col)` (o 3b esqueceu `default_sector_id`). Teste de banco insere com as mesmas colunas do serviço.

### Código aberto e instalação própria (Fase 5d)
- Licença MIT, repositório público (ADR 0026): nada de segredo, chave real ou dado de cliente em commit, issue ou log de CI.
- Nome antigo (ADR 0027): o produto era "Leadify". **Nunca troque** os rótulos HKDF `leadify:pii:*`/`leadify:secret:*` (perde todo dado cifrado) nem o prefixo `lfy_` da sessão WAHA (desconecta os números); migrations antigas também ficam como estão.
- Cadastro: `platform_settings.signup_enabled` (desligado = só com convite pendente ou a 1ª conta) e `org_creation_open` (desligado = só platform admin, ou a 1ª conta sem nenhuma empresa). A regra da empresa é no banco (`create_organization`, hint `org_creation_closed`). O `install.sh` fecha os dois numa instalação nova.
- Imagens: o CI publica `ghcr.io/<dono>/<repo>-{web,worker}:sha-<commit>` de cada commit verde do main; `infra/lib.sh` usa a do commit em uso e compila se não houver. Script de operação novo usa o `lib.sh` e passa no `shellcheck` (CI).
- As skills `.claude/skills/*-vendzen` são para o Claude **da VPS** de quem instala: tom leigo, uma pergunta por vez, nunca ler o `.env` nem pedir segredo no chat (senha do SMTP só por `set-env.sh --secret`, chave de IA só na tela). Mudou o instalador, os scripts ou um erro comum? Atualize a skill junto.

### Idempotência e filas
- Fila `jobs` + worker (`apps/worker`) desde a Fase 2: job criado por **trigger** no mesmo commit, `dedupe_key`, `SKIP LOCKED` + `NOTIFY`, backoff, `status='dead'` (ADR 0003/0008). **Trigger de banco nunca faz HTTP.**
- Webhooks (Fase 3): HMAC + `event_log` com `unique(organization_id, external_id)`; capturar `23505`.

## Anti-padrões (não faça)
- `console.log` (use `logger`); importar `pg`/`new Kysely` no app; importar `@vendzen/db/testing` fora de testes.
- Ler `organization_id`, `user_id` ou papel do body/query para decidir acesso.
- Confiar no `proxy.ts` para autorização (é só checagem otimista).
- `getSession()` do Supabase para identificar o usuário no servidor (use `getUser()`/`getClaims()`).
- Tela sem entrada na navegação (`src/components/app-shell/nav.ts`).
- Cache de servidor (`use cache`) em dados de tenant (ADR 0007).
- Esconder botão como única proteção: a action/rota sempre revalida.
- Cor da marca fixa no componente (`bg-green-700`): use os tokens do tema (`primary`, `highlight`, `bubble-out`, `sidebar-*`), ADR 0015. Dentro da barra lateral, `text-sidebar-foreground/70` em vez de `text-muted-foreground` (contraste).

## Comandos
```
pnpm install
pnpm db:start          # Supabase local (Docker) — aplica migrations + seed
pnpm env:local         # gera apps/web/.env.local (se já existe, só acrescenta variáveis novas)
pnpm waha:start        # WAHA local (http://127.0.0.1:3100) para o WhatsApp; pnpm waha:stop para parar
pnpm dev               # web (http://localhost:3000) + worker  (e-mails: http://127.0.0.1:54324)
pnpm --filter worker dev   # só o worker
pnpm db:reset          # recria o banco local do zero (migrations + seed)
pnpm lint | pnpm typecheck | pnpm test
pnpm test:db           # invariantes de banco + isolamento entre tenants (gate)
pnpm test:e2e          # Playwright + axe (sobe o app e o worker sozinho)
pnpm admin:grant <email> [--revoke]
```
Usuários do seed (senha `Vendzen-dev-123`): `admin|gerente|atendente|leitor@sorriso.test`, `...@horizonte.test`, `plataforma@vendzen.test`.
