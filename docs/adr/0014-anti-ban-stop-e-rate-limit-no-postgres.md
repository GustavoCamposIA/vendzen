# ADR 0014 — Anti-ban, STOP e rate limit da API no Postgres

- Status: aceito (2026-12-03), Fase 3b. Detalha a decisão 4 do plano da Fase 3 (sem Redis por enquanto).

## Contexto
O WAHA é não oficial: o número pode ser banido se mandar muito, rápido demais ou para quem nunca falou com ele. A spec (§5) pede limites por número, janela de horário, aquecimento, intervalo com variação, descadastro por STOP e motivo visível quando uma mensagem não sai. A API precisa de rate limit por token e por usuário e do teto diário do token, pendente desde a Fase 1.

## Decisão
1. **Anti-ban dentro do job `message.send`**, no mesmo ponto que já serializa o envio por número (ADR 0012). As regras são funções puras em `@leadify/core` (`evaluateChannel`, `warmupHold`), testadas sem banco. Ordem:
   - regras do número, que valem para toda a fila dele:
     1. janela de horário (dias e início/fim no fuso da organização, inclusive atravessando a meia-noite);
     2. teto por hora (janela móvel de 60 min, contada em `messages.dispatched_at`);
     3. teto por dia (dia local da organização);
     4. intervalo mínimo + variação aleatória desde o último envio (só espera; a mensagem não muda de status);
   - regras da mensagem:
     5. opt-out do destinatário (a mensagem **falha** com o motivo; não fica retida);
     6. aquecimento: nos primeiros dias do número, teto diário menor em degraus configuráveis, só para conversa fria. Resposta a quem escreveu nas últimas 24 h não conta.
2. **Mensagem retida** fica `status='held'` com `held_reason` legível ("Fora do horário de envio: sai amanhã às 08:00"), mostrado na bolha. O job é reagendado para quando a regra libera (`RescheduleError`, aplicado só depois do commit: o job volta a `pending` com `run_at` e sem gastar tentativa). Um job resolve uma mensagem, e cada mensagem na fila ou retida tem um job.
3. **Contagem exata em `messages`**, não em contadores: sobrevive a restart e não diverge.
4. **STOP** (`isStopMessage`): só quando a mensagem inteira, normalizada (sem acento, minúsculas, sem pontuação), é uma das palavras de `organizations.stop_keywords` (padrão: parar, sair, stop, descadastrar). "Não quero parar agora" não é STOP.
   - Gera `opt_outs` com `address_hash` = blind index do telefone canônico e do chatId (ADR 0010): a lista sobrevive à anonimização do contato sem guardar o telefone.
   - Marca `contacts.consent.whatsapp = false`.
   - Atendente pode marcar manualmente; só gerente reverte (auditado, com motivo).
5. **Rate limit da API** em tabela `unlogged` `api_rate_limits` com janela fixa (`app.hit_rate_limit`, só service role): 120 req/min por token, 300 req/min por usuário de sessão e `api_tokens.daily_request_limit` por dia. Estourou: 429 `rate_limited` com `Retry-After`; toda resposta leva `X-RateLimit-Limit/Remaining/Reset`.
6. **Retenção de mídia**: job de plataforma `media.cleanup`, agendado de hora em hora pelo worker (dedupe por dia), apaga do Storage a mídia mais velha que `organizations.media_retention_days`. A mensagem fica, com `media_status='expired'`.

## Consequências
- Sem Redis, um container a menos. A tabela `unlogged` perde os contadores se o Postgres cair, o que só zera janelas de 1 minuto. Redis entra quando houver mais de uma instância do app ou se a medição mostrar gargalo.
- A janela fixa permite até o dobro do limite na virada do minuto. É aceitável para proteção de abuso; não é cobrança.
- O anti-ban reduz o risco, não o elimina. A recomendação continua a mesma: chip secundário para o WAHA.
