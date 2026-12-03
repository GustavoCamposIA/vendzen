# Fase 5 — Captação por webhook e automações · Plano (5a + 5b)

> Status: **implementada em 2026-12-03** ([ADR 0022](../adr/0022-captacao-por-url-secreta.md), [ADR 0023](../adr/0023-motor-de-automacoes.md), roteiro em [fase-5-verificacao.md](fase-5-verificacao.md)).
> Desvios em relação a este plano (detalhes na ADR 0023):
> - "notificar a equipe" foi para a Fase 6;
> - `domain_events` não é particionada;
> - execuções só para gerente;
> - o teto da org marca `pulada`;
> - reenviar reabre a mesma execução;
> - o *dry run* é `/dry-run`;
> - "Nova fonte" é um formulário só, com o mapeamento na tela da fonte.
>
> Decisões do dono (2026-12-03):
> 1. **5a e 5b numa entrega só**: um roteiro manual e um commit no fim; as duas partes abaixo viram a ordem de construção.
> 2. **Automação pode mandar WhatsApp para qualquer contato com telefone**, inclusive quem nunca falou com o número (ex.: importado). Valem o anti-ban (limite diário, janela, warmup), o STOP e o opt-out. A tela de regra avisa do risco de banimento e da base legal (LGPD) quando a ação de envio está ligada.
> 3. **Editar regra ativa**: continua ativa e a mudança fica no audit log. Só regra nova nasce pausada.
> 4. **Depois da 5, a 5c fecha o MVP**: solicitações LGPD com aprovação e `docker compose` de produção com HTTPS numa VPS limpa.
> Fonte: spec §3 (Automação e captação), §4.4 (Webhooks & Automações), §5 (Automações QUANDO/SE/ENTÃO), §7 (SSRF, idempotência), §8 item 5 e §9 (critério do MVP).
> Reaproveita o que já existe:
> - a fila `jobs` com o worker (ADR 0003/0008) e o `event_log` com idempotência;
> - o envio com anti-ban e STOP da 3b (ADR 0014) e o rodízio `conversation.distribute`;
> - o `actor_kind = 'automation'` (já previsto no enum) e as tags em `contacts`/`leads`;
> - a proteção SSRF do worker (4b, `fetchPublicPage`).

Uma entrega só (decisão 1), construída em duas partes, nesta ordem. Uma migration por parte, testes de cada uma e um roteiro manual único.

| Parte | Resultado que dá para mostrar |
|---|---|
| **5a — Receber leads** | Criar uma fonte, copiar a URL (ou o formulário HTML pronto) e colar no site, Zapier, Make ou n8n. O lead que chega vira contato (sem duplicar) e negócio na etapa escolhida. Dá para ver os últimos recebimentos e mandar um lead de teste. |
| **5b — Automações** | Regras QUANDO/SE/ENTÃO que nascem pausadas. Ex.: "quando chegar lead do formulário do site, se a origem for Google, adicionar a tag `google`, atribuir no rodízio e mandar a mensagem de boas-vindas no WhatsApp". A aba Atividade mostra cada execução, ação por ação, com reenvio. Fecha o critério do MVP. |

---

## Decisões que proponho (viram ADRs)

1. **ADR 0022: captação por URL secreta, processada no worker.**
   - Cada fonte (`webhook_sources`) tem uma URL pública `/api/capture/{token}`, com um token aleatório de 32 bytes.
     - Guardamos só o hash do token. A URL aparece uma vez e pode ser girada.
     - Opcionalmente, a fonte exige **HMAC** (`X-Vendzen-Signature`) para quem consegue assinar (n8n, código próprio).
   - A rota só valida, grava em `event_log` (`source = 'capture'`) e responde **202**.
     - Idempotência: `Idempotency-Key` ou o id do evento no payload; sem eles, o hash do corpo dentro de 10 minutos.
     - Trigger cria o job `capture.process`, como o webhook do WAHA (nada de processar na rota).
   - Aceita JSON e `application/x-www-form-urlencoded`, este para o formulário HTML pronto.
     - Limite de 64 KB e rate limit por fonte e por IP (`api_rate_limits` da 3b).
     - Anti-spam no formulário: campo isca (*honeypot*) e tempo mínimo de preenchimento.
   - **Mapeamento** por fonte, de caminho no payload (`lead.phone`, `data.fields[0].value`) → campo do Vendzen: nome, telefone, e-mail, empresa, campos personalizados, tags, valor, observação, UTM.
     - Modelos prontos para os formatos comuns: formulário HTML do Vendzen, Elementor, Typeform, RD Station (webhook), genérico.
   - **Sem duplicar contato**:
     - procura por telefone canônico (`normalizePhone` + `phoneVariants`) e depois por e-mail;
     - achou → completa só os campos vazios e soma as tags; não achou → cria com `source = 'webhook'` e `source_meta` (fonte, UTM, página).
   - **Negócio**: cria na etapa da fonte. A fonte escolhe entre "sempre um novo" e "reaproveitar o aberto do mesmo funil" (padrão). Dono: fixo, rodízio entre membros escolhidos ou vazio.
   - Consentimento: a fonte declara a base legal (consentimento do formulário ou legítimo interesse) e o texto mostrado. Vai para `contacts.consent` com data e fonte (LGPD).
2. **ADR 0023: motor de automações por eventos de domínio, no worker.**
   - **Eventos de domínio** (`domain_events`) gravados por **trigger no mesmo commit** da mudança, **só com ids**:
     - `lead.created`, `lead.stage_changed`, `lead.status_changed`;
     - `contact.tag_added`, `contact.tag_removed`, `lead.tag_added`, `lead.tag_removed`;
     - `message.received`, `capture.received`, `conversation.resolved`.
   - Um job `automation.dispatch` por evento:
     - acha as regras **ativas** daquele gatilho;
     - avalia as condições;
     - cria `automation_runs` com `unique(rule_id, event_id)`: idempotência por (regra, evento), capturando `23505`;
     - executa as ações **em ordem**, cada uma com resultado em `automation_run_steps` (ok, pulada com motivo ou erro). Esse é o recibo por execução.
   - As ações rodam em `withOrg` com `actorKind: 'automation'` e `actorId` = regra. Ficam no `audit_log`, no `last_change_actor_kind` e na timeline do lead como "Automação: {nome}".
   - **Condições estruturadas**, sem código livre:
     - JSON `{ all|any: [{ campo, operador, valor }] }`, avaliado por função pura em `@vendzen/core`;
     - campos: tags, origem, funil, etapa, valor, dono, setor, canal, texto da mensagem (contém), dia/horário no fuso da org, campos personalizados.
   - **Gatilhos de tempo** ("lead parado há X na etapa", "X dias antes ou depois de uma data do lead/contato", "conversa sem resposta há X"):
     - o job `automation.sweep` roda a cada 5 min e gera o evento sintético;
     - `dedupe_key` = regra + alvo + o carimbo que reinicia a contagem (`stage_changed_at`, a data, a última mensagem): dispara uma vez por "parada".
   - **Proteções**:
     - eventos causados por automação carregam a profundidade; acima de 3 não disparam regras (evita laço);
     - teto por regra e contato (padrão 1 vez a cada 24 h, configurável);
     - teto por organização (ex.: 2.000 execuções/hora) → as excedentes ficam `held` com o motivo;
     - regra com 20 falhas seguidas é pausada sozinha e gera aviso.
3. **Enviar WhatsApp por automação passa pelo mesmo caminho do humano.**
   - A ação insere a mensagem `out/queued` com `sent_via = 'automation'`: anti-ban, janela de horário, warmup e STOP valem igual.
   - Contato com opt-out → passo **pulado** com o motivo, sem erro.
   - Texto com variáveis (`{{contato.primeiro_nome}}`, `{{lead.etapa}}`, `{{empresa.nome}}`…), validadas ao salvar.
   - Número de saída: o da regra ou, se vazio, o da última conversa do contato. Sem conversa, abre uma com `startConversation` no número da regra.
   - A conversa **não muda de dono** por causa da mensagem automática.
   - Vale para qualquer contato com telefone (decisão 2). O editor da regra mostra o aviso de risco de banimento e de base legal sempre que a ação de envio está na lista.
4. **Chamar webhook externo com proteção SSRF.**
   - A ação POSTa um JSON (evento, contato, lead) para uma URL https, assinado com o segredo da regra (`X-Vendzen-Signature`).
   - O código de busca segura do worker vira utilitário comum (`safeFetch`, ver ADR 0017):
     - DNS checado contra IP privado e recusa de IP literal privado;
     - até 3 redirecionamentos, 10 s e resposta lida até 64 KB.
   - Falha 5xx ou de rede = nova tentativa com backoff (3×); 4xx = erro final. O resultado fica no passo.

### Gatilhos e ações desta fase (o resto fica para as fases donas)

| Entra na Fase 5 | Fica para depois |
|---|---|
| **Gatilhos:**<br>- lead criado, mudou de etapa, ganho/perdido<br>- tag adicionada/removida (contato ou lead)<br>- mensagem recebida, conversa resolvida<br>- formulário/webhook recebido<br>- lead parado há X, data do lead/contato (ex.: aniversário)<br>- conversa sem resposta há X | Agendamento criado/alterado (Fase 8, agenda) · ligação perdida (telefonia, sem fase) |
| **Ações:**<br>- adicionar/remover tag<br>- criar ou mover lead, ganhar/perder com motivo<br>- atribuir dono do lead (fixo ou rodízio), atribuir conversa a pessoa ou setor (pela RPC `assign_conversation`)<br>- criar tarefa ou aplicar o plano de tarefas da etapa<br>- definir campo/data<br>- enviar WhatsApp (texto)<br>- notificar a equipe (aviso no app)<br>- chamar webhook externo<br>- esperar X minutos antes da próxima ação | Enviar e-mail (sem canal de e-mail ainda) · mensagem gerada pela IA, iniciar fluxo de follow-up e "pedir decisão à IA" (Fase 6, follow-up e skills) |

---

## 5a — Receber leads

### Banco (migration `…_captacao.sql`)

| Tabela | Essencial |
|---|---|
| `webhook_sources` | org, nome, tipo (`formulario/webhook`), `token_hash`, últimos 4 do token, `hmac_secret_enc` (opcional), modelo de mapeamento, `mapping` jsonb, funil/etapa, regra do negócio (`sempre_novo/reaproveitar_aberto`), dono (fixo/rodízio/vazio), tags fixas, base legal + texto de consentimento, ativa, criada por. Grants sem `token_hash`/`*_enc` para `authenticated`. |
| `webhook_lead_captures` | org, fonte, evento (`event_log`), status (`recebido/processado/ignorado/erro`), motivo, contato, lead, se o contato era novo, campos extraídos (sem payload cru), recebido em. Retenção de 90 dias. |
| `event_log` | `source` passa a aceitar `capture`. O payload cru fica aqui, com retenção de 30 dias para `capture` (limpeza no job diário). |

Fixtures nos dois tenants. RLS: gerente lê e escreve; atendente não vê fontes nem capturas (pode vir PII de quem não é da carteira dele).

### Telas — **Canais → Webhooks & Automações**, aba **Receber dados**
- Lista de fontes com o último recebimento, os recebidos nas últimas 24 h e os erros.
- **Nova fonte**, em três passos:
  1. tipo e modelo;
  2. funil, etapa, dono e tags;
  3. mapeamento, com uma prévia sobre o último payload recebido ou um exemplo colado.
- Depois de salvar: **copiar URL**, **copiar formulário HTML** (pronto para colar no site, com o campo de consentimento) e exemplos de `curl`/Zapier/n8n.
- **Mandar lead de teste**: entra com a tag `teste` e aparece no kanban.
- **Últimos recebimentos**: status, motivo e links para o contato e o negócio. Clicando, os campos extraídos e o JSON cru (só gerente, enquanto não expirar).
- **Girar token**: a URL antiga para de funcionar na hora, com confirmação.

### API
- `GET/POST /api/v1/webhook-sources`, `GET/PATCH/DELETE /api/v1/webhook-sources/:id`.
- `POST /api/v1/webhook-sources/:id/rotate-token`.
- `GET /api/v1/webhook-sources/:id/captures`.
- Público, fora do `/v1`: `POST /api/capture/:token` → 202 `{ ok, data: { capture_id } }`. Erros: 401 (token), 413 (tamanho), 429 (limite).

### Testes
- **Unitários**: extração por caminho, modelos de mapeamento, telefone canônico, honeypot.
- **Banco**: RLS e isolamento das fontes e capturas; `token_hash` sem grant; uma org nunca resolve o token de outra.
- **Worker**:
  - lead novo cria contato e negócio na etapa;
  - telefone já existente reaproveita o contato e completa campos;
  - "reaproveitar aberto" não duplica o negócio;
  - mesmo `Idempotency-Key` não duplica;
  - payload sem telefone e sem e-mail → `ignorado` com motivo;
  - rodízio de dono.
- **E2E**: criar fonte → `POST` na URL → o lead aparece na etapa do kanban e em "Últimos recebimentos" (axe nas telas).

---

## 5b — Automações

### Banco (migration `…_automacoes.sql`)

| Tabela | Essencial |
|---|---|
| `domain_events` | org, tipo, ids do alvo (contato, lead, conversa, mensagem, captura), ator (`actor_kind`/`actor_id`), profundidade, criado em. Particionada por mês, retenção de 90 dias. Trigger enfileira `automation.dispatch` **só se** houver regra ativa daquele gatilho na org (sem custo para quem não usa). |
| `automation_rules` | org, nome, descrição, gatilho (+ parâmetros: etapa, tag, X horas…), `conditions` jsonb, `actions` jsonb (lista ordenada), `status` (`pausada/ativa/pausada_por_erro`), teto por contato, número de saída, segredo do webhook (cifrado), falhas seguidas, revisada por/em, criada por. |
| `automation_runs` | org, regra, evento, alvo, status (`executando/ok/parcial/erro/retida/pulada`), motivo, início/fim, `unique(rule_id, event_id)`. Retenção de 180 dias. |
| `automation_run_steps` | run, ordem, ação, status, resultado (ids criados, mensagem enfileirada, HTTP do webhook), erro, tentativas. |

Fixtures nos dois tenants. RLS: gerente gerencia; atendente vê as execuções que tocaram contatos que ele vê (no histórico do contato). Trigger de auditoria em `automation_rules`.

### Regras
- **Nasce pausada.** Ativar é do gerente e grava "revisada por/em".
- Editar uma regra ativa não a pausa (decisão 3): a mudança vale na hora e fica no `audit_log`, com o antes e o depois.
- **Testar**: escolhe um evento recente real (ou um lead) e mostra o que *aconteceria*, passo a passo, sem executar nada (*dry run*).
- Esperar X minutos = o run fica `retida` com `run_at` futuro, e o job continua de onde parou.
- Reenviar uma execução com erro = novo run a partir do passo que falhou. Os passos `ok` não se repetem.

### Telas — aba **Automações** e aba **Atividade**
- **Automações**:
  - lista com status, gatilho e as execuções/erros dos últimos 7 dias;
  - editor em três blocos (**QUANDO** / **SE** / **ENTÃO**), com seletores, sem JSON. As ações se reordenam e as variáveis são inseridas por botão;
  - modelos prontos: "Boas-vindas ao lead do formulário", "Lead parado 3 dias → tarefa para o dono", "Tag `vip` → atribuir ao gerente", "Ganhou → mensagem de agradecimento".
- **Atividade**:
  - linha do tempo de execuções (filtro por regra, status e contato);
  - abrindo uma, cada ação com o resultado e os links (lead, mensagem, tarefa);
  - **Reenviar** nas com erro.
- No lead e no contato, a timeline mostra "Automação: {regra}" nas mudanças que ela fez.
- **Faixa de aviso** para gerente quando uma regra é pausada por erro.

### API
- `GET/POST /api/v1/automations`, `GET/PATCH/DELETE /api/v1/automations/:id`.
- `POST /api/v1/automations/:id/activate | pause | test`.
- `GET /api/v1/automations/:id/runs`, `GET /api/v1/automation-runs/:id`, `POST /api/v1/automation-runs/:id/retry`.

### Testes
- **Unitários**: avaliador de condições (todos os operadores, fuso, horário), variáveis do texto, validação das ações (Zod), cálculo do `dedupe_key` dos gatilhos de tempo.
- **Banco**:
  - RLS e isolamento das regras e execuções;
  - `unique(rule_id, event_id)`;
  - evento gravado no mesmo commit da mudança;
  - sem regra ativa, nenhum job.
- **Worker**:
  - lead criado → tag + mensagem `queued` com `sent_via='automation'`;
  - regra pausada não dispara;
  - opt-out → passo pulado;
  - laço (regra A põe tag que dispara B que tira tag…) para na profundidade 3;
  - teto por contato;
  - "lead parado" dispara uma vez por parada e de novo depois de mudar de etapa;
  - esperar X minutos;
  - webhook externo: IP privado recusado, 5xx com nova tentativa, assinatura conferida;
  - 20 falhas → pausada por erro + aviso;
  - reenviar não repete passo `ok`.
- **E2E (critério do MVP)**: criar fonte e regra "lead do formulário → tag `site` + mensagem de boas-vindas" → ativar → `POST` na URL. O lead aparece na etapa com a tag, a mensagem sai no WAHA falso, e a Atividade mostra a execução.

### Roteiro manual com o número real (`docs/fases/fase-5-verificacao.md`)
- Colar o formulário pronto numa página HTML local e preencher com o seu celular → receber a boas-vindas no WhatsApp.
- Zapier ou n8n: mandar um lead de teste para a URL.
- Lead parado (com X = 2 min para testar) → tarefa criada para o dono.

## Fora desta fase (e onde fica)
- Integrações nativas (Meta Lead Ads, RD Station por API, Google Forms com OAuth) → Fase 9. O webhook genérico cobre Zapier, Make e n8n já.
- Ações de IA e fluxos de follow-up → Fase 6.
- Editor visual de fluxo (com ramificações) → depois. Nesta fase cada regra é uma lista linear de ações.

## Pronto quando
Lead capturado por webhook entra na etapa certa e dispara uma automação que adiciona tag e envia mensagem (critério do MVP, spec §9), com o recibo da execução na aba Atividade.
