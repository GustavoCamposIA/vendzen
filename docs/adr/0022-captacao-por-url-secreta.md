# ADR 0022 — Captação de leads por URL secreta, processada no worker

- Status: aceito (2026-12-03), Fase 5.

## Contexto
Os leads chegam de formulário do site, Elementor, Typeform, RD Station, Zapier, Make e n8n. Cada ferramenta manda um formato, quase nenhuma assina o corpo, e o formulário do site é público (robôs). O mesmo envio pode chegar duas vezes. O lead tem que virar contato sem duplicar quem já existe, e o negócio tem que cair na etapa certa.

## Decisão
1. **Fonte = URL secreta.** Cada `webhook_sources` tem `POST /api/capture/{token}`, com `token = cap_` + 24 bytes aleatórios.
   - Guardamos só `token_hash` (sha256) e os 4 últimos caracteres. A URL aparece uma vez; "Gerar nova URL" invalida a anterior na hora.
   - `token_hash` e `hmac_secret_enc` não têm grant de SELECT para `authenticated`. O token resolve a org (`withService` só para achar a fonte); nunca se lê org do corpo.
2. **A rota só valida e grava.**
   - Limite de 64 KB (413); rate limit de 120/min por fonte e 30/min por IP com hash (429 + `Retry-After`).
   - Fonte desativada → 410. Token desconhecido → 404.
   - HMAC opcional por fonte: `X-Leadify-Signature` = HMAC-SHA256 hex do corpo cru (aceita prefixo `sha256=`); sem ele, 401.
   - Aceita JSON, `x-www-form-urlencoded` e multipart. Formulário do navegador recebe uma página de agradecimento; o resto, 202 `{ ok, data: { capture_id } }`.
   - Idempotência em `event_log` (`unique(organization_id, source, external_id)`): `Idempotency-Key`, senão o `id` do payload, senão o hash do corpo numa janela de 10 min. Repetido → 200 `{ ok, data: { duplicate: true } }`, sem novo recebimento.
   - O corpo cru vai para `event_log` (`source = 'capture'`), e o trigger cria o job `capture.process`, como no WAHA (ADR 0012). Nada de processar na rota.
3. **Processamento no worker** (`capture.process`, uma transação com lock por evento; o rodízio trava a fonte):
   - Anti-spam do formulário: campo isca `_hp` e tempo mínimo `_t` (2,5 s) → `ignorado` com motivo.
   - Extração por **mapeamento** (`caminho no payload → campo`), sobre modelos prontos (`TEMPLATE_MAPPINGS`: formulário do Leadify, Elementor, Typeform, RD Station, genérico). Campo em branco = o Leadify procura sozinho pelos nomes comuns.
   - Sem telefone válido nem e-mail → `ignorado`.
   - **Contato sem duplicar**: procura pelas variantes do telefone canônico (`contacts` e `contact_phones`), depois por e-mail. Achou → preenche só o que está vazio e soma tags. Não achou → cria com `source = formulario|webhook` e `source_meta` (fonte, UTM, página).
   - **Negócio** na etapa da fonte: "reaproveitar o aberto do mesmo funil" (padrão: soma tags e anota a mensagem) ou "sempre novo". Dono fixo, rodízio entre membros escolhidos (vai para quem recebeu lead desta fonte há mais tempo) ou o dono do contato.
   - **Consentimento (LGPD)**: a fonte declara a base legal e o texto. Vai para `contacts.consent.captacao` com data, fonte, página e se a caixa foi marcada.
   - O resultado fica em `webhook_lead_captures` (status, motivo, contato, lead, se eram novos, campos extraídos **sem** o corpo cru).
4. **Retenção:** corpo cru 30 dias (`event_log`), recebimentos 90 dias, no job diário `automation.cleanup`. "Processar de novo" funciona enquanto o corpo existir.
5. **Acesso:** fontes e recebimentos são só de gerente para cima (os recebimentos trazem PII de quem não é da carteira do atendente).

## Consequências
- Ferramenta que não deixa configurar cabeçalho funciona sem HMAC: a URL é o segredo. Por isso ela é mostrada uma vez e pode ser girada.
- Lead que chega com a fonte desativada some (410). Isso é intencional: desativar é parar de aceitar.
- O mesmo lead reenviado depois de 10 min sem `Idempotency-Key` vira outro recebimento, mas não duplica o contato, e com "reaproveitar aberto" também não duplica o negócio.
- Integrações nativas (Meta Lead Ads, RD por API, Google Forms) ficam para a Fase 9.
