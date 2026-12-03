# ADR 0023 — Motor de automações por eventos de domínio, no worker

- Status: aceito (2026-12-03), Fase 5.

## Contexto
O dono quer regras "QUANDO acontece X, SE as condições batem, ENTÃO faça A, B, C", sem código. As ações mexem em contato, lead, conversa e tarefa, mandam WhatsApp e chamam sistemas de fora. Elas precisam:
- obedecer às mesmas regras de banco de quem usa a tela (RLS, RPCs, anti-ban, STOP);
- deixar recibo;
- não entrar em laço;
- não repetir quando o worker cai no meio.

## Decisão
1. **Eventos de domínio por trigger, no mesmo commit.**
   - `app.emit_domain_event` grava em `domain_events` **só com ids** (contato, lead, conversa, mensagem, captura) e enfileira `automation.dispatch`.
   - Só grava se houver regra **ativa** daquele gatilho na org: quem não usa automação não paga nada.
   - Gatilhos:
     - lead criado, mudou de etapa, ganho, perdido;
     - tag adicionada ou removida (contato ou lead);
     - mensagem recebida, conversa resolvida;
     - formulário/webhook recebido (quando a captura vira `processado`).
   - O evento leva o ator (`actor_kind`/`actor_id`) e a **profundidade** (`app.automation_depth`).
2. **Gatilhos de tempo** (lead parado há X horas, data do contato/lead, conversa sem resposta há X):
   - `app.automation_sweep()` roda a cada 5 min (job `automation.sweep`) e cria o evento da regra.
   - O `dedupe_key` leva o carimbo que reinicia a contagem: `stage_changed_at`, a data, `last_inbound_at`. Dispara uma vez por "parada" e de novo depois de mudar de etapa.
3. **Execução** (`automation.dispatch` → `automation_runs` + `automation_run_steps`):
   - Uma execução por regra e evento: `unique(rule_id, event_id)`. Se o worker cair, a execução `executando` é retomada do `next_step`.
   - Antes de criar a execução, nesta ordem:
     1. profundidade ≥ 3 → `pulada` (evita laço: A põe tag que dispara B que tira a tag…);
     2. teto por contato (`max_per_contact` em `window_hours`, padrão 1 em 24 h) → sem registro;
     3. teto da org (2.000/h) → `pulada` com o motivo;
     4. condições → sem registro se não batem.
   - **Uma transação por passo**, com o resultado gravado no passo: `ok`, `pulada` (com motivo, ex.: opt-out) ou `erro`. Passo `ok` não se repete.
   - As ações rodam em `withOrg` com `actor_kind = 'automation'` e `actor_id` = regra. Assim ficam no `audit_log`, em `last_change_actor_kind` e na linha do tempo do lead como "Automação: {regra}".
   - Atribuir conversa grava o motivo "Automação: {regra}" no histórico de atribuição.
   - Tarefas criadas por automação, IA ou token ficam com `created_by = null` (`app.actor_user_id_now()`), porque `created_by` é FK de `auth.users`. O ator fica na auditoria.
4. **Condições estruturadas**, sem código livre. `{ mode: all|any, items: [{ field, op, value }] }`, avaliadas por função pura (`evaluateConditions`, `@leadify/core`) sobre um retrato do contato, lead, conversa e evento.
   - Campos: tags, origem, funil, etapa, valor, dono, setor, canal, texto da mensagem, dia e hora no fuso da org, UTM, campos personalizados.
5. **Ações**:
   - adicionar ou remover tag;
   - criar lead, mover de etapa, ganhar, perder com motivo;
   - atribuir o lead (fixo ou rodízio) e a conversa (pessoa ou setor);
   - criar tarefa ou aplicar o plano da etapa;
   - definir campo;
   - enviar WhatsApp;
   - chamar webhook;
   - esperar.
6. **WhatsApp pelo mesmo caminho do humano.**
   - A ação insere `out/queued` com `sent_via = 'automation'`: anti-ban, janela, warmup e STOP da ADR 0014 valem igual. Opt-out → passo `pulada`.
   - Pode ir a qualquer contato com telefone (decisão do dono). O editor avisa do risco de banimento e da base legal.
   - Número: o da regra, senão o da última conversa, senão o primeiro conectado. Sem conversa, abre uma com o dono do contato, e a conversa não muda de dono.
   - Texto com variáveis (`{{contato.primeiro_nome}}`, `{{lead.etapa}}`, `{{empresa.nome}}`…), validadas ao salvar.
7. **Esperar X** = execução `retida` com `resume_at`; o job `automation.run` continua de onde parou.
8. **Webhook externo**:
   - POST JSON assinado com o segredo da regra: `X-Leadify-Signature: t=<epoch>,v1=<HMAC-SHA256 de "t.corpo">`, mais `Idempotency-Key` estável por passo.
   - Busca segura comum do worker (`safeRequest`, que agora também atende o `fetchPublicPage` da ADR 0017): DNS e IP literal checados contra rede privada, 10 s, resposta lida até 64 KB, sem seguir redirecionamento em POST.
   - 5xx, 429 ou falha de rede → nova tentativa em 30 s e 2 min (3 no total), com o passo `aguardando`. 4xx → erro final.
9. **Regra nasce pausada.** A RLS só aceita inserir `pausada`; ativar grava "revisada por/em" (trigger).
   - Editar uma ativa mantém ativa (decisão do dono) e fica no `audit_log` com o antes e o depois.
   - 20 falhas seguidas → `pausada_por_erro`, com faixa de aviso na tela. Execuções de teste não contam.
10. **Acesso.** Regras, execuções e passos são só de gerente para cima. `domain_events` não tem grant para `authenticated`.
11. **Retenção** (`automation.cleanup`, diário): execuções terminadas 180 dias; eventos 90 dias, salvo os de execuções ainda abertas.

## Desvios do plano
- **"Notificar a equipe"** saiu desta fase. Não há central de avisos no app ainda; entra com a Fase 6 (follow-up), junto com as ações de IA.
- **`domain_events` não é particionada.** O volume é baixo, porque só grava com regra ativa, e a limpeza diária basta. Particionar fica para quando passar de alguns milhões de linhas.
- **Atendente não vê as execuções** no histórico do contato: ele vê o efeito (a tag, a mensagem, "Automação" na linha do tempo), e o recibo fica com o gerente.
- **Teto da org** marca a execução como `pulada` com o motivo, não `retida`: reprocessar em massa depois de um pico mandaria mensagens fora de hora.
- **Reenviar** reabre a mesma execução a partir do passo com erro, em vez de criar outra. O recibo fica num lugar só, e os passos `ok` não se repetem.
- Na API, o *dry run* é `POST /automations/:id/dry-run` (em vez de `/test`, que soaria como execução de verdade).

## Consequências
- Mudança feita por automação dispara outras regras, até a profundidade 3. Cadeias mais longas param com o motivo visível em Atividade.
- Uma regra que falha 20 vezes seguidas para sozinha. Quem corrigir precisa reativar (e a ativação vira nova revisão).
- O custo de quem não usa automação é um `exists` por mudança nas tabelas com gatilho.
