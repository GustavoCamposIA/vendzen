# ADR 0035 — Avisos para a equipe

- Status: aceito (2026-12-05), Fase 10a. Plano: [fase-10-plano.md](../fases/fase-10-plano.md). Base: [ADR 0011](0011-tempo-real-por-sse.md) (tempo real), [ADR 0023](0023-motor-de-automacoes.md) (automações) e [ADR 0024](0024-lgpd-titulares.md) (LGPD).

## Contexto
A equipe só ficava sabendo de uma conversa atribuída, de um cliente que a IA passou para humano ou de
uma tarefa vencendo se estivesse com a tela certa aberta. A spec (§4.6) pede notificações internas, e a
ação "notificar equipe" das automações (§5) não existia. O follow-up (10b) também precisa avisar quem
atende quando o cliente responde.

## Decisão

### 1. Quem cria aviso
- Só o banco e o worker, por `app.notify(org, usuário, tipo, título, texto, link, contato, dedupe, force)`
  (security definer, só `service_role`).
- A função não cria quando:
  - a pessoa não é membro ativo da empresa;
  - a pessoa desligou o tipo (salvo `force`);
  - já existe aviso do mesmo tipo e assunto nos últimos 10 min (sem `dedupe`);
  - a mesma `dedupe_key` já existe para a pessoa (índice único parcial).
- `authenticated` não insere nada: lê os próprios avisos e só grava `read_at` (grant por coluna).
- O texto padrão leva só o primeiro nome do contato (`app.first_name`).

### 2. Quando chega aviso
Todos por trigger, no mesmo commit, salvo onde diz job:

| Tipo | Origem | Para quem |
|---|---|---|
| `conversa` | `assignment_events` | quem recebeu (não quando a pessoa se atribuiu) |
| `ia_passou` | `agent_cases` → job `notification.handoff` 2 min depois | supervisores do setor; sem supervisor, gerentes e admins. Só se a conversa ainda estiver sem responsável |
| `tarefa` | job `notification.sweep` (a cada minuto) | responsável: vence em 1 h e venceu (até 24 h). A chave leva o prazo |
| `reuniao` | `bookings` (insert, status, horário) | quem atende, menos quando foi a própria pessoa |
| `alerta_ia` | `ai_alerts` | gerentes e admins |
| `automacao_pausada` | regra → `pausada_por_erro` | gerentes e admins |
| `automacao` | ação `notify_team` do worker | pessoa, papel ou acima, setor, dono do lead, responsável pela conversa ou dono do contato |
| `followup` | 10b | responsável pela conversa; sem responsável, dono do contato |

- O aviso de automação **não desliga** (`force`): quem configurou foi o gerente. A chave é
  `automacao:{execução}:{passo}:{pessoa}`, então tentar o passo de novo não repete o aviso.
- `ia_passou`, `alerta_ia` e `automacao_pausada` só vão a gerentes. A tela de preferências mostra esses
  tipos só para quem é gerente.

### 3. Tempo real
- Sinal `notification` com o id do aviso e o `user` do destinatário, nunca o texto. Sai no insert e
  quando muda o `read_at`, para o sino de outra aba zerar também.
- A rota `/api/realtime` descarta o sinal `notification` de outra pessoa: ele nem sai do servidor.
- O sino relê pela API (`GET /api/v1/notifications?limit=20`). Aviso novo:
  - toca um som curto, gerado pelo WebAudio, sem arquivo;
  - com a aba em segundo plano, mostra o aviso do navegador, se a pessoa ligou e o navegador deu
    permissão.
- O aviso com a aba fechada (Web Push) fica para depois. É a recomendação 2 do plano.

### 4. Preferências
- `notification_preferences`: uma linha por pessoa e empresa, auditada. Guarda `muted_kinds text[]`
  (com check contra os tipos que desligam), `sound` (ligado) e `browser` (desligado).
- O plano falava de jsonb. Ficou `text[]` porque o `= any` do `app.notify` e o check ficam mais simples.
- Sem linha = tudo ligado, com som.

### 5. Sem auditoria nos avisos
- `notifications` não tem trigger de `audit_log`.
- Os avisos são derivados de eventos que já são auditados (atribuição, reunião, alerta, execução de
  automação) e são muitos.
- Marcar como lido também não é auditado. As preferências são auditadas.

### 6. Retenção e LGPD
- Job diário `notification.cleanup`: apaga os lidos com mais de 90 dias e qualquer aviso com mais de 180.
- `app.erase_contact` virou um invólucro:
  - troca o texto dos avisos do titular (e dos contatos mesclados nele) por "[apagado – LGPD]";
  - depois chama a cadeia anterior, renomeada para `app.erase_contact_agenda`;
  - acrescenta `avisos` ao recibo.
- A próxima fase que mexer no apagamento segue o mesmo padrão: renomeia e embrulha.

### 7. API e tokens
- `GET /api/v1/notifications` (filtros `unread`, `kind`, `limit`, `before`; `meta.unread` e
  `meta.has_more`) e `POST /api/v1/notifications/read` (`{ ids }` ou `{ all: true }`).
- Com token, valem os avisos do usuário dono do token, como as outras rotas de usuário.

## Consequências
- Um aviso nunca nasce de dado do body: quem e para quem saem do banco. Tela e API só leem e marcam
  como lido.
- Trigger novo que gera aviso chama `app.notify` (ou `app.notify_managers`). Nunca insere em
  `notifications` direto, para respeitar as preferências e o "não repetir".
- Tipo novo de aviso exige mudar quatro lugares juntos:
  - o check da tabela;
  - `NOTIFICATION_KINDS` em `@vendzen/core`;
  - o ícone (`notification-icon.tsx`);
  - se for desligável, `MUTABLE_NOTIFICATION_KINDS` e o check de `muted_kinds`.
- O sino faz uma leitura a cada sinal. Com muitos avisos seguidos são várias leituras curtas, que o
  índice parcial de não lidos aguenta.
