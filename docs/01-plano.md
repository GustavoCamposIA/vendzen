# Vendzen — Plano técnico v0 (**aprovado em 2026-12-02**)

> **Respostas do dono (2026-12-02):** ajustes da seção 5 aprovados · dev local com Docker Desktop · WAHA gratuito (≥ 2026.6.1) · distribuição: **SaaS hospedado pelo dono** (cadastro self-service de organizações; billing e `/admin` sobem de prioridade, instalador vira deploy interno) · `git init` local, GitHub depois.

> Base: [00-especificacao.md](00-especificacao.md). Nada foi codado ainda.
> Seções: 1 decisões · 2 arquitetura · 3 fluxos · 4 esquema inicial · 5 onde proponho mudar a spec · 6 riscos · 7 Fase 1 · 8 o que preciso de você.

---

## 1. Decisões de stack

Mantenho a stack sugerida, com quatro ajustes (marcados com ⚠ e justificados na seção 5).

| Camada | Escolha |
|---|---|
| Repositório | Monorepo **pnpm workspaces + Turborepo** |
| App | Next.js (App Router, versão estável atual) + React + TS `strict` + Tailwind + shadcn/ui · i18n com `next-intl` (pt-BR primeiro) |
| Banco | Postgres 17 via **Supabase self-hosted ⚠ enxuto** (db, auth, rest, realtime, storage, kong) + `pgvector` + `pg_trgm` |
| Migrations | **SQL puro** (`supabase/migrations`), porque RLS, funções e triggers são o centro do modelo |
| Acesso a dados | **Kysely** tipado (tipos gerados do banco) no servidor e no worker; `supabase-js` só para auth, realtime e storage no cliente |
| Contexto de tenant | Dois helpers obrigatórios: `withUser(session)` (transação com `role authenticated` + claims do JWT, então **a RLS vale**) e `withOrg(orgId)` (service role, injeta `organization_id` em toda query). Uma regra de lint proíbe o client cru fora desses helpers |
| Auth | Supabase Auth (GoTrue). **MFA TOTP nativo** (AAL2); "dispositivo confiável" e códigos de recuperação feitos por nós |
| Fila | `event_log` (entrada idempotente) + `jobs` com `FOR UPDATE SKIP LOCKED` · ⚠ **worker contínuo acordado por `NOTIFY`**; o cron fica só para o que depende de tempo |
| Criptografia | AES-256-GCM na aplicação, chave mestra no `.env` e versão da chave gravada no texto cifrado (permite rotação) · *blind index* HMAC-SHA256 para CPF e telefone |
| Rate limit | Redis (janela fixa), com fallback em memória |
| IA | Vercel AI SDK · ⚠ embeddings por provedor que os tenha (Anthropic não oferece) |
| MCP | ⚠ **Um único registro de tools `crm_*`**, usado pelo agente interno e pelo `/api/mcp` externo |
| Logs/erros | `pino` (logger central, request-id) + Sentry com scrub de CPF/e-mail/telefone |
| Testes | Vitest (unitário + invariantes de banco contra Postgres real) · Playwright + axe (E2E) · GitHub Actions |
| Deploy | Docker Compose + Caddy; instalador `install.sh` (Fase 10) |

---

## 2. Arquitetura

```
                        ┌─────────── VPS (docker compose) ───────────────────────────┐
 navegador ──HTTPS──► Caddy ──► web (Next.js: UI, /api/v1, /api/mcp, webhooks)       │
 WhatsApp ◄──► WAHA ──webhook HMAC──┘        │ Kysely (withUser / withOrg)            │
 Meta Cloud API ─────webhook HMAC───┘        ▼                                         │
                                       Supabase: Postgres + RLS · Auth · Realtime ·   │
                                       Storage · REST                                  │
                                             ▲  LISTEN/NOTIFY · SKIP LOCKED            │
                     worker (agente, RAG, mídia, envios, automações, LGPD) ───────────┤
                     scheduler (mesma imagem do worker: só enfileira jobs por tempo) ─┤
                     Redis (rate limit, throttle anti-ban)                            │
                        └──────────────────────────────────────────────────────────────┘
```

Estrutura do monorepo:

```
apps/
  web/            Next.js: telas, /api/v1, /api/mcp, /api/webhooks/*, /api/internal/* (Bearer)
  worker/         processos `worker` e `scheduler` (mesmo código, comandos diferentes)
packages/
  db/             cliente Kysely, tipos gerados, withUser/withOrg, helpers de teste de RLS
  core/           domínio puro: RBAC, dinheiro, fractional index, vocabulário, schemas Zod, erros
  channels/       adapters de canal (WAHA, Meta, …) com interface única: send, normalizeInbound, verify
  ai/             provedores, ligação por finalidade, RAG, guardrails before-send, orçamento, traces
  tools/          registro das tools crm_* (Zod in/out, RBAC, idempotência), consumido por ai/ e pelo MCP
  ui/             componentes shadcn compartilhados
supabase/
  migrations/     SQL versionado · seed.sql (2 tenants de demonstração)
infra/            docker-compose.{dev,prod}.yml, Caddyfile, install.sh (Fase 10)
docs/             especificação, este plano, adr/
```

Regra de ouro: **a regra de negócio mora em `core`/`tools`**. Tela, API REST, MCP e agente são só portas para a mesma função, que valida (Zod), checa RBAC, executa, audita e emite evento. Assim, "IA é assignee de primeira classe" e "MCP obedece ao mesmo RBAC" valem por construção, não por disciplina.

---

## 3. Fluxos-chave

**Mensagem recebida (meta: aparecer na inbox em menos de 2 s)**
1. `POST /api/webhooks/waha/:channelSessionId` → valida HMAC com o segredo **daquela sessão** (é dele que vem a org, nunca do body).
2. `INSERT event_log … ON CONFLICT (organization_id, external_id) DO NOTHING`, seguido de `pg_notify` (o trigger só notifica, nunca faz HTTP). Responde 200.
3. O worker acorda pelo `NOTIFY` (com polling de 1 s como rede de segurança), normaliza, faz upsert de contato e conversa e insere a mensagem. A Realtime entrega na inbox.
4. Jobs derivados: baixar mídia → Storage → transcrição/OCR; detectar STOP; agendar o turno da IA.

**Turno do agente**
- Job `ai.turn` com chave de deduplicação por conversa e `run_at = última mensagem + N s`. Uma nova mensagem só empurra o `run_at` adiante: é o debounce.
- Portões antes do LLM: contato autorizado e sem `force_human`, conversa sem `bot_silenced_until`, etapa sem `requires_human`, orçamento disponível. Se algum falha → handoff ou aviso, **sem chamar o LLM**.
- Contexto → RAG (filtrado por `organization_id`) → LLM com as tools permitidas **para aquele agente** → guardrails before-send → envio pelo adapter (throttle anti-ban no Redis) → trace e custo → avaliação de handoff.

**Escrita idempotente**: toda criação via API exige `Idempotency-Key` (tabela `idempotency_keys`, resposta guardada por 24 h). Toda tool chamada pela IA usa a chave `hash(job_id, tool, input)`.

---

## 4. Esquema inicial (Fases 1–3)

### Convenções (valem para tudo)
- PK `uuid` v7 (ordenável, bom para índice). `organization_id uuid NOT NULL` com FK e **primeiro campo de todo índice composto**.
- `ENABLE ROW LEVEL SECURITY` em toda tabela de tenant (sem `FORCE` — ver ADR 0007). Policies usam `organization_id = any((select app.user_org_ids())::uuid[])` (o `select` faz o Postgres cachear a função por query) e `app.has_role(org, 'manager')`.
- `created_at`/`updated_at timestamptz` (trigger) · dinheiro em `*_cents bigint` + `currency char(3)` · enums do Postgres para estados.
- Responsável polimórfico ⚠ feito com **duas FKs + CHECK**: `owner_kind ('user'|'ai_agent')`, `owner_user_id`, `owner_agent_id`, com `CHECK` exigindo exatamente uma preenchida. Mantém a integridade referencial, o que um `owner_id` genérico não faz.
- Tabelas entram **na fase em que são usadas**. Nada de criar as ~120 da spec já no início.

### Fase 1 — Fundação
| Tabela | Essencial |
|---|---|
| `organizations` | name, slug único, timezone, currency, locale, `mfa_required`, `media_retention_days`, branding jsonb, onboarding jsonb |
| `organization_members` | org, user_id, `role` (`viewer<agent<manager<admin`), status, unique(org,user) |
| `platform_admins` | user_id |
| `invitations` | org, email, role, token_hash, expires_at, accepted_at, invited_by |
| `audit_log` | org, actor_kind (`user/ai_agent/automation/api_token/system`), actor_id, action, entity, entity_id, diff jsonb, request_id, ip · **append-only** (UPDATE/DELETE revogados + trigger que bloqueia) · particionada por mês (retenção de 5 anos) |
| `api_tokens` | org, name, prefix (`tok_xxxx`), `token_hash`, scopes[], role máximo, teto de uso, last_used_at, expires_at, revoked_at |
| `idempotency_keys` | org, key, route, request_hash, status, response jsonb, expires_at, unique(org,key,route) |
| `mfa_recovery_codes`, `trusted_devices` | user_id, hash, expires_at |

Funções: `app.user_org_ids()`, `app.has_role(org, role)`, `app.is_platform_admin()`, todas `SECURITY DEFINER STABLE` com `search_path` fixo.

### Fase 2 — Contatos, funil, kanban
| Tabela | Essencial |
|---|---|
| `contacts` | name, phone_e164, email, `cpf_enc`, `cpf_hash`, birth_date, address jsonb, tags text[], custom_fields jsonb, source + source_meta, consent jsonb, blocked_at/reason, anonymized_at, merged_into, force_human, ai_authorized_at, owner_user_id · unique(org, phone_e164) parcial (não mesclados) · índice trigram no nome |
| `contact_phones`, `companies`, `company_people` | como na spec (CNPJ com hash; enriquecimento via BrasilAPI em job) |
| `tags` | catálogo por org (nome, cor), pra não ter só texto solto; o array `tags[]` continua sendo a fonte rápida de filtro |
| `custom_field_defs` | org, entity (`contact/lead/company`), key, label, type, options |
| `pipelines` | name, slug, is_default, archived_at, vocabulary jsonb, settings |
| `stages` | pipeline, name, `position numeric`, color, is_won, is_lost, win_probability, expected_days, requires_human, agent_stage_hint |
| `leads` | pipeline, stage, contact, title, status, ⚠ `rank text` (fractional index), value_cents, currency, recurring_*, owner (duas FKs + CHECK), expected_close_at, won/lost_reason, source, tags, custom_fields, stage_changed_at, `last_change_actor_kind` · índice (org, stage_id, rank) |
| `lead_activities` | timeline append-only (tipo, ator, payload) |
| `lead_notes`, `lead_attachments` | — |
| `loss_reasons` | por pipeline |
| `tasks` | title, due_at, priority, status, lead/contact, assignee, recurrence (RRULE), stage_task_plan_id |
| `imports` | arquivo, mapeamento, status, contadores, erros (processado no worker) |

### Fase 3 — WhatsApp e inbox
| Tabela | Essencial |
|---|---|
| `channel_sessions` | provider, phone, status/health, `credentials_enc`, `webhook_secret_hash`, daily_limit, hourly_limit, warmup_stage, send_window, entry_pipeline/stage, create_lead_on_new_conversation |
| `conversations` | contact, channel_session, ⚠ status, assignee (duas FKs + CHECK), sector_id, unread_count, last_message_at/preview/direction, snooze_until, bot_silenced_until, last_handoff_at/reason, active_agent_id, intent, tags, rag_eligible |
| `messages` | conversation, direction, type, body, media_path/mime/size, status (`queued/held/sent/delivered/read/failed`), `held_reason` (anti-ban, aparece na thread), sent_via, sent_by, reply_to, edited_at, revoked_at, derived_text, `external_id` unique(org, channel_session, external_id) |
| `conversation_notes`, `conversation_drafts`, `quick_replies` | — |
| `assignment_events` | conversa, de→para (kind+id), por quem, motivo · append-only |
| `sectors`, `sector_members`, `attendant_availability` | — |
| `opt_outs` | org, phone_hash, motivo, origem (STOP, manual, campanha) |
| `event_log` | org, source, external_id, type, payload, received_at, processed_at, error · unique(org, external_id) |
| `jobs` | org, type, payload, `dedupe_key` (unique parcial enquanto pendente), run_at, attempts, max_attempts, locked_at/by, last_error, status (`pending/running/done/dead`) · a dead-letter é `status='dead'`, visível na UI |

---

## 5. Onde proponho mudar a spec

1. **Fila: worker contínuo, não "drenado por cron".** Com cron a cada minuto, o debounce do agente e o critério de menos de 2 s na inbox não fecham. Proposta: o worker fica de pé, acorda por `LISTEN/NOTIFY` e pega jobs com `SKIP LOCKED`. O scheduler só enfileira o que é por tempo (follow-up, lead parado, lembretes, limpeza). Mantém "trigger nunca faz HTTP" e não adiciona dependência.
2. **Supabase enxuto.** O self-hosted completo tem cerca de 12 containers (Studio, Analytics, Vector, imgproxy…). Em produção subo só o necessário; o Studio fica opcional e atrás de autenticação. **VPS mínima recomendada: 4 GB de RAM** (com WAHA).
3. **Status de conversa.** A spec mistura estado com atribuição (`claimed` e `ai_handling` são, na verdade, "quem está atendendo"). Proposta: `status = open | pending | resolved | closed | archived` e a atribuição em `assignee_kind`/`assignee_*`. "Claimed" e "IA atendendo" viram filtros derivados. Isso elimina combinações impossíveis, como `ai_handling` com assignee humano.
4. **Fractional indexing em `text`** (biblioteca `fractional-indexing`), não `numeric`: números de ponto flutuante perdem precisão depois de muitas inserções no mesmo lugar. `stages.position` pode continuar numérica (poucas linhas, reordenação rara).
5. **Um só registro de tools.** As tools `crm_*` são definidas uma vez (Zod, RBAC, idempotência) e expostas para o agente interno, para o MCP externo e, quando fizer sentido, para a API REST.
6. **Embeddings.** A Anthropic não tem modelo de embedding. Padrão proposto: OpenAI `text-embedding-3-small` (1536 dimensões). A coluna `vector` tem dimensão fixa; trocar o modelo dispara um job de reindexação da base daquele tenant.
7. **Escopo da Fase 1 inclui CI**: o teste de isolamento entre tenants roda em todo push desde o primeiro dia.

---

## 6. Riscos

| Risco | Impacto | Mitigação |
|---|---|---|
| **WhatsApp não oficial** (WAHA) viola os termos da Meta: números podem ser banidos | Alto | Anti-ban (throttle, jitter, janela, teto, warmup), motivo da retenção visível, Meta Cloud API como caminho oficial e texto claro no onboarding |
| ~~Licença do WAHA~~ — **resolvido**: desde a versão 2026.6.1 o WAHA é todo gratuito (Plus incorporado ao Core: sessões ilimitadas, mídia). Fonte: waha.devlike.pro, conferido em 2026-12-02 | Baixo | Fixar versão ≥ 2026.6.1 da imagem pública `devlikeapro/waha`; adapter de canal mantido |
| Vazamento entre tenants pelo service role (que ignora a RLS) | Crítico | `withOrg` obrigatório + lint + testes de isolamento também para rotas de service role + revisão de toda query cross-org |
| **Prompt injection pelo cliente no WhatsApp** (o agente tem tools que movem leads e enviam mensagens) | Alto | Tools escopadas à conversa e ao contato atuais, allowlist por agente, guardrails before-send, nenhuma tool de leitura em massa para o agente de atendimento, orçamento por org |
| Performance da RLS com joins grandes | Médio | Funções `STABLE` + `(select …)`, índices começando por `organization_id`, testes de carga no kanban e na inbox |
| Upgrades do Supabase self-hosted quebram coisas | Médio | Versões fixadas, backup antes de atualizar, rollback (Fase 10) |
| LGPD × backups: o anonimizado continua nos backups antigos | Médio | Retenção de backup documentada e reaplicação das anonimizações após restore (tabela de marcas de apagamento) |
| Escopo: 10 fases, cerca de 120 tabelas | Alto | Fases fechadas e demonstráveis; nada fora da fase atual sem ADR |
| Ambiente local: esta máquina (Windows) não tem Docker nem Supabase CLI | Bloqueia a Fase 1 | Ver seção 8 |
| O nome "Vendzen" já é usado por outros produtos | Baixo/médio | Verificar marca no INPI e domínio antes de investir em identidade visual |

---

## 7. Fase 1 — o que entrego

- Monorepo, `docker-compose.dev.yml` (Supabase enxuto + Mailpit para e-mail local), scripts `pnpm dev | test | db:reset | db:types`.
- Migrations da Fase 1, funções RLS, seed com **2 tenants e usuários dos 4 papéis**.
- Login, cadastro, criação de organização, troca de organização, convites por e-mail/link, MFA TOTP com política por org, códigos de recuperação.
- RBAC no servidor (`requireRole`) e layout com navegação lateral em grupos (as entradas das fases futuras ficam ocultas, para nenhuma tela sem porta).
- `/api/v1`: envelope `ok/fail`, `X-Request-Id`, autenticação por cookie ou `tok_`, `Idempotency-Key`, endpoints `me`, `organizations`, `members`, `invitations`, `api-tokens`.
- Audit log append-only + tela de leitura para admin.
- Onboarding em 5 passos (só o esqueleto; cada passo é preenchido na fase correspondente).
- `/admin` mínimo: tenants e usuários.
- Páginas 403/404/500/503, error boundaries, skeletons.
- **Testes**: unitários do RBAC e do envelope; **isolamento entre tenants** (cada tabela × cada papel × leitura/escrita, gerado a partir do catálogo do banco, para que tabela nova sem RLS **quebre o CI**); E2E de login → criar org → convidar.
- `CLAUDE.md` com as convenções e anti-padrões, ADRs 0001–0005 (monorepo, Kysely+SQL, fila, status de conversa, criptografia), roteiro de verificação manual.

**Pronto quando**: `pnpm test` passa, inclusive o teste de isolamento, e o roteiro manual (dois navegadores, dois tenants) confirma que um não vê o outro.

---

## 8. O que preciso de você antes de começar

1. **Ambiente de desenvolvimento.** Esta máquina não tem Docker. Recomendo instalar o **Docker Desktop (com WSL2)**: o Supabase local e o WAHA dependem dele. A alternativa é um projeto Supabase na nuvem só para desenvolvimento, mas aí o WAHA fica para depois.
2. ~~WhatsApp não oficial~~ — **resolvido**: WAHA gratuito (≥ 2026.6.1) já tem multi-número e mídia; segue a spec.
3. **Modelo de distribuição.** (a) SaaS hospedado por você, com muitos clientes numa instalação; (b) cada cliente instala na própria VPS; ou (c) os dois. Isso muda a prioridade de billing, da área `/admin` e do instalador.
4. **Aprovação dos 7 ajustes da seção 5**, principalmente o worker contínuo e o novo status de conversa.
5. **Git.** Posso rodar `git init` aqui? Você já tem repositório no GitHub para o CI?

As chaves de IA (Anthropic e OpenAI) só serão necessárias na Fase 4.
