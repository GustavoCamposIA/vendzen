# Leadify — Especificação original (fonte da verdade)

> Texto entregue pelo dono do produto em 2026-12-02. Não editar; mudanças de escopo vão em ADRs (`docs/adr/`).
> Nome do produto: **Leadify**.

---

## 0. Missão

Construa um **sistema operacional de vendas com agentes de IA, nativo em WhatsApp**: um CRM self-hosted e multi-tenant em que **pessoas e agentes de IA atendem, qualificam e movem leads no funil lado a lado**, com governança, auditoria e LGPD desde o dia 1.

Público: negócios brasileiros que vendem conversando (e-commerce, clínicas, imobiliárias, infoprodutos, agências, serviços). O produto deve ser **multi-nicho por configuração** (vocabulário), não por código.

Princípios inegociáveis:
1. **O agente de IA opera o CRM, não enfeita.** Lê contexto real, responde, qualifica, move o lead, agenda, e sabe passar para um humano.
2. **IA é assignee de primeira classe**, sujeita às mesmas regras de governança de um atendente humano.
3. **Nada morre no silêncio**: follow-up automático e radar de leads esfriando.
4. **Humano no comando**: handoff auditado, RBAC, orçamento de IA por organização, gate humano em mudanças do agente.
5. **Seus dados na sua VPS**: instalação e atualização com 1 comando.
6. **Todo o CRM exposto como tools MCP**, para qualquer agente externo operar.

---

## 1. Stack sugerida (pode trocar, justificando)

| Camada | Escolha |
|---|---|
| App | Next.js (App Router) + React + TypeScript estrito, Tailwind + shadcn/ui |
| Banco | Postgres (Supabase self-hosted) com **RLS em toda tabela tenant-aware**, extensão `pgvector` |
| Auth | Supabase Auth, cookie HttpOnly/SameSite=Strict; **sempre validar o usuário no servidor** |
| Realtime | `postgres_changes` para inbox/kanban; broadcast para sinais leves |
| Storage | Bucket privado, URLs assinadas |
| WhatsApp | WAHA (QR code, multi-número) **e** Meta Cloud API (canal oficial, templates) |
| Filas | Tabela `event_log` + workers drenados por cron. **Trigger de banco nunca faz HTTP.** |
| Rate limit | Redis (janela fixa), com fallback em memória |
| IA | Vercel AI SDK com provedores intercambiáveis (Anthropic, OpenAI, Google, OpenRouter), configurável por parte do sistema |
| Validação | Zod em toda entrada externa |
| Observabilidade | Sentry com scrub de PII (CPF/e-mail/telefone) |
| Deploy | Docker Compose: app, worker, scheduler, WAHA, Redis, Supabase, Caddy (HTTPS automático) |

Processos: **app** (UI + API), **worker** (agente, RAG, mídia, LGPD), **scheduler** (cron que chama endpoints internos), **WAHA**.

---

## 2. Multi-tenancy, papéis e segurança (fundação — construa primeiro)

- Entidade **organização (tenant)**. Toda tabela de negócio tem `organization_id NOT NULL`. RLS via função `user_org_ids()`.
- Usuário pode pertencer a várias organizações. Há também **platform admins** (super-admin da instalação) com área `/admin` (tenants, usuários, uso, incidentes, módulos, marca, e-mail/SMTP, atualização do sistema).
- **4 papéis por organização**: `viewer` < `agent` < `manager` < `admin`. RBAC **no servidor** em toda rota. Escopo de visualização por papel (agent vê só o que é seu/do seu setor; manager vê o todo).
- Rotas administrativas com service role **devem filtrar `organization_id` manualmente**, resolvido de fonte confiável (sessão/JWT/segredo do webhook), **nunca do body**.
- **MFA TOTP opcional**, ligado por quem administra (política por plataforma e por organização). Códigos de recuperação, dispositivos confiáveis.
- **API REST `/api/v1`**: JSON snake_case, UUID, ISO-8601 UTC, dinheiro em `_cents` + `currency`. Envelope `ok()/fail()`. Auth por cookie **ou** `Authorization: Bearer tok_...` (API tokens com escopo). `X-Request-Id` em toda resposta. **`Idempotency-Key`** nas criações.
- **Audit log append-only** (retenção 5 anos) em toda mutação.
- Convites de equipe por link/e-mail; onboarding guiado do tenant (conectar WhatsApp → funil → equipe → configurar IA → teste).

---

## 3. Modelo de dados (entidades principais)

Todas com `organization_id`, `created_at/updated_at`. Abaixo só o essencial.

**Pessoas e empresas**
- `contacts`: nome, telefone (E.164), e-mail, CPF (**criptografado + hash**), nascimento, endereço, tags[], `custom_fields` jsonb, origem + metadados, consentimento (jsonb), bloqueado/motivo, anonimizado, `merged_into`, `force_human` (IA nunca responde), `ai_authorized_at`, dono da carteira.
- `contact_phones`, `contact_identities` (unificação entre canais), `companies` (CNPJ, razão social, CNAE, endereço; enriquecimento via BrasilAPI), `company_people`.

**Funil**
- `pipelines`: nome, slug, padrão, arquivado, **`vocabulary` jsonb** (rótulos: lead→Cliente/Paciente/Comprador; won→Pago/Agendado/Fechado), settings.
- `stages`: pipeline, nome, `position` (numérico), cor, `is_won`, `is_lost`, `win_probability`, duração esperada, `requires_human`, dica para o agente (`agent_stage_hint`).
- `leads` (negócios): pipeline, stage, contato, título, `status` (`open|won|lost`), `position_in_stage` (**fractional indexing**), `value_cents`, valor recorrente (período/meses), dono (usuário **ou agente de IA**: `owner_kind`), data prevista, motivo de ganho/perda, origem, tags, custom_fields, `stage_changed_at`.
- `lead_activities` (timeline), `lead_notes`, `lead_attachments`, `lead_links`, `lead_scores`, `lead_risk_states`, `lead_reactivations`.
- `tasks`: título, vencimento, prioridade, status, lead/contato, responsável, recorrência, planos de tarefas por etapa.
- `goals` (metas por usuário/período), `sales_records` (vendas registradas).

**Atendimento**
- `channel_sessions`: provedor (`waha|meta|telegram|webchat|…`), número, status/saúde, limites diários, warmup, credenciais **criptografadas**, funil/etapa de entrada, "conversa nova cria negócio?".
- `conversations`: contato, canal, `status` (`open|pending|claimed|ai_handling|resolved|closed|archived`), atribuído a (humano **ou** IA: `assignee_kind`), setor, `unread_count`, `last_message_*`, `snooze_until`, `bot_silenced_until`, último handoff + motivo, agente de IA ativo + intenção, tags, elegível para RAG.
- `messages`: direção, tipo (texto/áudio/imagem/vídeo/doc/…), `body`, mídia (storage path, mime, tamanho), status/ack (enviada/entregue/lida/erro), `sent_via` (humano/IA/automação/campanha), responde-a, editada/revogada, texto derivado de mídia (transcrição/OCR).
- `conversation_notes` (internas), `conversation_drafts`, `assignment_events` (histórico de transferências), `attendant_sectors` + membros, `attendant_availability`.
- `message_templates`/`quick replies` (respostas rápidas com variáveis), `meta_templates` (sincronizados da Meta).
- `scheduled_messages` (agendamento de mensagem).

**IA**
- `ai_agents`: nome, kind, canal, modelo, `system_prompt`, config, guardrails, modo de operação, **versões** (`ai_agent_versions`, publicar/rollback, canais por versão), prioridade, pausado/arquivado.
- `ai_routers` (+ membros e decisões): **roteador de intenção** por número que escolhe o agente.
- Conhecimento (RAG): `ai_knowledge_sources` (arquivo, URL, texto, FAQ), `ai_chunks` (embedding `vector`), versões da base, `ai_faq_items`, `knowledge_searches`.
- `org_memory_*` (memória da operação, versionada), `skills` (+ versões/ativações), `playbooks`, `golden_candidates`.
- Execução/custo: `ai_agent_runs`, `agent_turn_traces`, `ai_invocations`/`llm_calls`, `ai_budgets` (**teto de gasto por org**), `ai_pricing`, `ai_provider_credentials`, `ai_purpose_bindings` (qual provedor/modelo para conversa, embedding, sentimento, etc.), `before_send_traces`.
- `agent_cases` (casos entregues a humano) + eventos/chat interno, `agent_inbox_items`.
- Flywheel: `flywheel_distiller_proposals`, `flywheel_judge_verdicts` (a IA propõe melhorias a si mesma; **humano aprova**).
- Follow-up: `followup_flows` (versionados), `followup_enrollments`, eventos de entrega.

**Automação e captação**
- `webhook_sources` (URL pública com token para receber leads de forms/Zapier/n8n; mapeia para funil/etapa), `webhook_lead_captures`, `webhook_events_log`.
- `automation_rules` (**QUANDO/SE/ENTÃO**: `trigger_event`, `conditions` jsonb, `actions` jsonb, ativa/pausada), `automation_rule_runs`, rodízio de atribuição.
- `event_log` (fila; `unique(organization_id, external_id)`), `job_queue`, `cron_jobs`, `idempotency_keys`.

**Comercial**
- `proposals` (+ itens, versões, numeração ano/número, validade, PDF, status, enviada/decidida), `proposal_templates`.
- `catalog_products` (+ apresentações, feeds), `orders` (e-commerce), `materials` (arquivos que o agente pode enviar).
- `campaigns` (disparo em massa: público por filtro, mensagem/template, janela horária, teto diário/horário, intervalo, pausar/retomar, `recipients`, `suppressions`).
- `prospecting_campaigns`/`candidates` (prospecção ativa: busca de empresas, auditoria de site).
- Financeiro leve: `financial_accounts/entries`, `recurring_entries`, `payment_receipts`, cobrança/assinaturas do próprio SaaS (opcional).

**Agenda**
- `calendar_event_types`, `calendar_appointments` (status, responsável, sala/recurso, local/URL, lembretes, confirmação, desfecho), disponibilidade e exceções, recursos, serviços e profissionais, lista de espera, **sincronização bidirecional com Google Calendar**.

**Conformidade e plataforma**
- `lgpd_requests` (exportar/apagar/corrigir), marcas de apagamento, `storage_redaction_queue`, `api_tokens`, `api_audit_log`, `incidents`, `push_subscriptions`, `notifications/avisos`, `system_version`/`system_update_runs`, `platform_branding`.

---

## 4. Módulos e telas (o que o usuário opera)

Navegação lateral em grupos. **Toda tela deve ter porta na navegação** (nenhuma só acessível por URL).

### 4.1 Atendimento
- **Inbox em 3 painéis em tempo real**: lista de conversas (filtros: minhas/não atribuídas/IA/pendentes/setor/tag/não lidas, busca, snooze) · thread (texto, mídia, áudio, emoji, responder, editar/revogar, notas internas, rascunhos, respostas rápidas com `/`, agendar envio) · painel do contato (customer 360).
- **Atribuição/transferência** auditada para humano, setor ou **agente de IA**; fila com posição e **rodízio**; disponibilidade do atendente; roteamento automático por intenção.
- **Handoff IA→humano** com motivo, silenciamento do bot (`bot_silenced_until`) e retomada.
- Indicadores: SLA/tempo de espera, mensagem presa, motivo de retenção anti-ban visível.
- **Radar**: leads/conversas que esfriaram e ainda estão abertos.
- **Satisfação** pós-atendimento (CSAT) e **Ouvidoria** (reclamações).

### 4.2 CRM
- **Kanban** por funil (drag & drop com fractional indexing, filtros, totais por etapa, valor ponderado por probabilidade, previsão/forecast), vocabulário configurável.
- **Funis** (CRUD de etapas, motivos de perda, vocabulário, funil de clientes).
- **Contatos** (lista, importação CSV/planilha com mapeamento e deduplicação, mesclar duplicados, tags, campos personalizados, bloqueio, carteira por vendedor) e **Empresas** (CNPJ + enriquecimento).
- **Página do lead**: timeline, notas, anexos, tarefas, propostas, conversas, valor, recorrência, ganhar/perder com motivo.
- **Tarefas** (lista/agenda, recorrência, planos por etapa).
- **Propostas**: modelos, itens do catálogo, geração de PDF, envio pelo WhatsApp, versionamento, aceite/recusa.
- **Agenda** (visões dia/semana, tipos de evento, recursos, lembretes e confirmação automáticos, lista de espera, Google Calendar).
- **Produtos/Catálogo** e **Pedidos**; integração **Nuvemshop** (produtos, pedidos, webhooks LGPD); padrão adapter para VTEX/Shopify depois.
- **Campanhas** (disparo com proteções anti-ban, descadastro/STOP, base legal LGPD) e **Prospecção ativa**.

### 4.3 Agente de IA
- **Agentes**: criar/editar prompt, modelo, guardrails, canal; **rascunho → testar → publicar → rollback** (versões).
- **Roteadores** de intenção; **Provedores/Credenciais** (chaves criptografadas; escolha por finalidade); **Conhecimento** (RAG: upload, URL, FAQ, reindexar, status); **Memória da organização**; **Skills** (ações que o agente executa sozinho); **Casos** (entregas a humano) e **Alertas**.
- **Follow-ups**: fluxos de retomada com tempo adaptativo, gatilho por etapa do funil, fila com rodízio, cancelamento ao cliente responder.
- **Execuções** (trace de cada turno: contexto, RAG, tools, custo) e **Uso e orçamento**.
- **Evolução da IA**: mostra se o agente melhora, onde erra e o que falta ensinar; **Propostas** de melhoria aplicáveis como nova versão **com aprovação humana**.

### 4.4 Canais
- **Conexões**: parear número por QR (WAHA) ou conectar Meta Cloud API; saúde, reconexão, warmup, limite diário, templates aprovados, grupos de sessões.
- **Webhooks & Automações** (visível a manager/admin), 3 abas: **Receber dados** (criar fonte, copiar URL/formulário pronto, lead de teste, últimos recebimentos) · **Automações** (regra nasce **pausada** até revisão) · **Atividade** (timeline de execuções, resultado por ação, reenvio manual).
- Outros canais opcionais: Telegram, webchat, e-mail (Resend/SMTP), telefonia VoIP.

### 4.5 Análise
- **Desempenho** (funil, conversão por etapa, performance por atendente, tempo de resposta), **Metas**, **Relatórios** diários de operação, **Evolução da IA**, **Audit log**, atribuição de anúncios (Meta/Google Ads: click refs, conversões enviadas de volta).

### 4.6 Organização/Configurações
Equipe e convites · setores e distribuição · perfil · notificações (inclusive push PWA) · tags · templates · API tokens · segurança (MFA, sessões) · LGPD (solicitações) · organização (fuso, moeda, retenção de mídia, marca) · billing · atualização do sistema pela tela (com backup automático e rollback) · **servidor MCP externo**.

---

## 5. Regras de negócio críticas

**WhatsApp**
- Webhooks de entrada com **HMAC** + idempotência por `external_id`; gravar em `event_log` e processar no worker.
- **Anti-banimento**: throttle + jitter entre envios, janela de horário, teto diário/horário por número, warmup de número novo; quando retido, **explicar o motivo na conversa**.
- **STOP detection** ("parar", "sair"…) → opt-out imediato do contato e supressão em campanhas.
- Mídia baixada e persistida no Storage; áudio transcrito, imagem/PDF com texto derivado para o agente.
- Para Meta oficial: respeitar janela de 24h; fora dela só template aprovado.

**Turno do agente**
Inbound → HMAC/idempotência → `event_log` → worker → **debounce** (agrupa mensagens seguidas) → escolhe agente (roteador) → monta contexto (histórico, perfil, lead, pedidos, memória da org) → **RAG** (busca vetorial por tenant) → LLM com **tools MCP** → **guardrails "before-send"** (checagens antes de enviar) → envia pelo canal → registra trace/custo → **handoff** se houver gatilho (pedido explícito, sentimento negativo, fora de escopo, etapa `requires_human`, contato `force_human`, orçamento estourado).
- IA só responde se o contato estiver autorizado, a conversa não estiver silenciada e o orçamento não estourou.
- **Sentimento** analisado por mensagem; negativo cria aviso/handoff.
- Conversas resolvidas marcadas como "úteis" viram candidatas a conhecimento (**revisão humana antes de ingerir**).

**Automações (QUANDO/SE/ENTÃO)**
- Gatilhos: lead criado, lead mudou de etapa, tag adicionada/removida, mensagem recebida, lead parado há X tempo, data do funil/aniversário, ligação perdida, formulário recebido, agendamento criado/alterado.
- Condições sobre contato, lead, tags, horário, canal.
- Ações: adicionar/remover tag, criar ou mover lead, atribuir dono (com rodízio), criar tarefa/plano de tarefas, enviar WhatsApp/e-mail/mensagem de IA, iniciar fluxo de mensagens, definir setor, definir data, notificar equipe, chamar webhook externo (com proteção SSRF), pedir decisão à IA.
- Limite de execuções por contato, janela do canal respeitada, **idempotência por (regra, evento)**, recibo por execução.

**Governança**
- Transferência sempre grava evento de atribuição (quem, de→para, motivo).
- Mudança de etapa grava `last_change_actor_kind` (humano/IA/automação).
- Agentes externos via MCP obedecem ao mesmo RBAC por token.

**LGPD**
- Consentimento registrado e auditado; CPF criptografado + hash.
- **Anonimização preferida a delete**, em cascata (contato, mensagens, mídia no storage, embeddings).
- Export de dados do titular em worker; solicitações com fluxo de aprovação.
- Retenção de mídia configurável por tenant; Sentry sem PII.

**Dinheiro**: sempre inteiro em centavos + moeda. **Datas**: UTC no banco, fuso da org na exibição.

---

## 6. Servidor MCP (o CRM como infraestrutura para agentes)

Endpoint `/api/mcp` autenticado por **Bearer `tok_…`** (token com escopo e teto de uso), com rate limit e audit de cada chamada. Tools nomeadas `crm_*`, agrupadas em:
- **Leads/funil**: listar/contar/criar/obter lead, mover etapa, criar/arquivar etapa, forecast, leads em risco.
- **Contatos**: buscar/obter contato, pedidos do contato.
- **Conversas/mensagens**: listar/contar/obter conversa e histórico, enviar WhatsApp, iniciar conversa e enviar, rascunhos, atribuir, fechar, handoff humano, enviar material.
- **Agenda**: tipos de evento, horários livres, agendar/encontrar-e-agendar, confirmar, cancelar, listar.
- **Comercial**: buscar produtos, rascunhar/preparar proposta, tarefas (criar/listar/excluir).
- **Follow-up**: inscrever em fluxo, cancelar, listar.
- **Operação**: fila, status do canal, automações e execuções, atendentes disponíveis, memória da org, casos humanos.
- **Administração de agentes**: listar, salvar rascunho, testar, publicar, rollback.
- **Dados externos**: consultar bases externas conectadas (somente leitura, parametrizadas).
- Tools de escrita são **idempotentes** (chave derivada do job + hash do input) e devolvem erros legíveis para o modelo.
- Opcional: **servidores MCP por agente** (até N por agente; chave estática ou OAuth por contato).

---

## 7. Requisitos não funcionais

- **Segurança**: RLS testada em CI (teste de isolamento entre tenants é gate), segredos criptografados em repouso, validação Zod, proteção SSRF em webhooks de saída, cron endpoints com Bearer fail-closed, HMAC nos webhooks.
- **Confiabilidade**: workers idempotentes (`unique` + captura de violação `23505`), retries com backoff, dead-letter visível na UI.
- **Desempenho**: inbox e kanban com paginação/virtualização; realtime sem polling.
- **Observabilidade**: logger central (sem `console.log`), request-id correlacionado ao audit, healthchecks por serviço.
- **Acessibilidade e i18n**: PT-BR primeiro, estrutura para EN/ES; páginas 403/404/500/503; skeletons de loading; error boundaries.
- **Operação**: instalador de 1 comando (pergunta só o domínio, gera todos os segredos, sobe HTTPS), backup antes de atualizar, atualização pela tela, rollback, desinstalador.
- **Testes**: unitários, invariantes de banco (RLS), E2E (Playwright + axe), jornadas críticas.

---

## 8. Ordem de construção (entregue em fases, cada uma demonstrável)

1. **Fundação**: tenant, auth, RBAC, RLS + teste de isolamento, audit, convites, API `/v1` + tokens, onboarding.
2. **Contatos + funil + kanban** (vocabulário, fractional indexing, importação CSV, tags, tarefas).
3. **WhatsApp + Inbox** (WAHA, webhooks HMAC, mídia, realtime, atribuição, notas, respostas rápidas, anti-ban, STOP).
4. **Agente de IA v1**: provedores/credenciais, agente com prompt, RAG, handoff, orçamento, traces.
5. **Webhooks de captação + automações** QUANDO/SE/ENTÃO + event_log/cron.
6. **Follow-up, radar, sentimento, roteadores, skills, memória**.
7. **MCP server** + administração de agentes por versão (publicar/rollback).
8. **Agenda, propostas (PDF), catálogo, campanhas, metas/relatórios**.
9. **LGPD completa**, Meta Cloud API, Nuvemshop, anúncios (Meta/Google), flywheel de auto-aprimoramento com gate humano.
10. **Instalador/atualizador self-host**, área platform-admin, hardening.

---

## 9. Critérios de aceite do MVP (fases 1–5)

- Dois tenants não enxergam dados um do outro (teste automatizado prova).
- Mensagem recebida no WhatsApp aparece na inbox em < 2 s, com mídia.
- Um agente de IA, com base de conhecimento carregada, responde, cria/atualiza o lead e move de etapa; um pedido "quero falar com humano" gera handoff auditado e silencia o bot.
- Lead capturado por webhook entra na etapa correta e dispara uma automação que adiciona tag e envia mensagem.
- Estourar o orçamento de IA da org interrompe as respostas do agente e gera aviso.
- Pedido de apagamento LGPD anonimiza contato, mensagens e embeddings.
- `docker compose up` (ou instalador) sobe tudo com HTTPS em uma VPS limpa.

---

## 10. Como quero a entrega

1. Comece por um **plano curto** (arquitetura, esquema inicial do banco, riscos) e **espere minha aprovação** antes de codar.
2. Depois entregue **fase a fase**, cada uma com migrations, testes e um roteiro de verificação manual.
3. Documente decisões (ADRs curtas) e mantenha um `CLAUDE.md`/`AGENTS.md` com as convenções acima (multi-tenancy, idempotência, RBAC, LGPD, anti-patterns).
4. Se algo aqui for ambíguo, **pergunte antes** de assumir. Se achar que uma decisão acima é ruim, diga e proponha alternativa.
