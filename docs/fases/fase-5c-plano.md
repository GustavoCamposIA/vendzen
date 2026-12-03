# Fase 5c — LGPD do titular e produção com HTTPS · Plano

> Status: **implementada em 2026-12-03** ([ADR 0024](../adr/0024-lgpd-titulares.md), [ADR 0025](../adr/0025-producao-vps.md), manual em [operacao.md](../operacao.md), roteiro em [fase-5c-verificacao.md](fase-5c-verificacao.md)). Falta só a rodada na VPS do dono (parte B do roteiro). Desvios do plano estão nas ADRs.
> Decisões do dono (2026-12-03):
> 1. **Gerente já aprova**: gerente ou admin registra e aprova; atendente e leitor não veem.
> 2. **Auditoria intacta**: o apagamento não mexe no `audit_log`. Base legal: obrigação legal e exercício regular de direitos (LGPD art. 7º II e VI, art. 16 I); acesso continua restrito a quem tem `audit.read`.
> 3. **Ele tem VPS e domínio**: o `install.sh` é validado nela no fim. Ele roda os comandos e eu acompanho; não digito senhas.
> 4. **Backup só na própria VPS**: `docs/operacao.md` ensina a baixar uma cópia de vez em quando.
> Fecha os dois critérios do MVP que faltam (spec §9):
> - "Pedido de apagamento LGPD anonimiza contato, mensagens e embeddings".
> - "`docker compose up` (ou instalador) sobe tudo com HTTPS em uma VPS limpa".
> Fonte: spec §5 (LGPD), §7 (Operação), §9; ADR 0006 (SaaS hospedado pelo dono), ADR 0010 (PII cifrada).
> Reaproveita:
> - o `anonymizeContact` da Fase 2, que hoje limpa o contato e o que a IA derivou;
> - a fila `jobs` e o worker;
> - o bucket privado de mídia;
> - a retenção de mídia por organização (`media.cleanup`).

Uma entrega, construída em duas partes nesta ordem, com um roteiro manual único e um commit no fim (como a 5).

| Parte | Resultado que dá para mostrar |
|---|---|
| **LGPD — solicitações do titular** | O titular pede (por WhatsApp, e-mail ou telefone) e alguém da equipe registra a solicitação: exportar, apagar ou corrigir. Um gerente ou admin aprova, e o worker executa. A exportação gera um arquivo para baixar. O apagamento anonimiza em cascata, com recibo do que foi limpo. Prazo de 15 dias à vista. |
| **Produção** | Numa VPS limpa (Ubuntu 24.04): um script pergunta o domínio, gera os segredos e sobe tudo com HTTPS. Inclui Postgres, Auth, Storage, app, worker, WAHA, Caddy e backup diário. |

---

## O que falta hoje no apagamento

O botão **Anonimizar** (Fase 2) limpa o contato (nome, telefone, e-mail, CPF, endereço, campos, tags), os telefones extras, a transcrição da mídia, as buscas e os traces da IA. **Não** limpa:

| Onde ainda fica dado pessoal | O que a 5c faz |
|---|---|
| `messages.body`, legendas, nome do arquivo, reações | Texto trocado por "Mensagem apagada (LGPD)", reações e metadados zerados. |
| Arquivos de mídia no Storage (bucket `media`) | Apaga os objetos, e a mensagem fica `media_status = 'erased'`. |
| `conversations.external_chat_id`, `contact_identities` (número/ID do WhatsApp) | Zera. Se a pessoa escrever de novo, vira um contato novo. |
| `conversation_notes`, `conversation_drafts`, `lead_notes`, `agent_cases` (resumo) | Texto trocado por "[removido – LGPD]". O registro e o autor ficam. |
| Títulos de lead e de tarefa com o nome | Troca o nome do contato por "Contato anonimizado" onde ele aparece. Lead, valor e etapa ficam: são dados da empresa. |
| `webhook_lead_captures.fields`, corpo cru em `event_log` (captação e WAHA) | `fields = {}`; os eventos crus do contato são apagados. |
| `contacts.consent` | Fica só o registro de que houve consentimento e de quando ele foi revogado, sem texto livre. |
| `audit_log.diff` (os snapshots têm nome, telefone…) | **Fica intacto** (decisão 2): append-only, 5 anos, acesso restrito. |
| `opt_outs` | **Fica**: é só um hash. Sem ele, o número voltaria a receber mensagem; manter é obrigação de respeitar o STOP. |

"Embeddings" na spec: as conversas não têm embeddings próprios. Os trechos vetorizados são da base de conhecimento da empresa. O que liga o titular à IA (buscas, traces, texto derivado da mídia) já sai hoje. Isso vai escrito na ADR.

---

## Decisões que proponho (viram ADRs)

1. **ADR 0024 — Solicitações do titular com aprovação, executadas no worker.**
   - Tabela `lgpd_requests`:
     - org, contato, tipo (`exportar` / `apagar` / `corrigir`), canal de chegada, descrição;
     - status `aberta → aprovada → executando → concluida`, ou `recusada` com motivo, ou `erro`;
     - quem pediu, quem aprovou e quando;
     - prazo (`due_at` = abertura + 15 dias, art. 19 da LGPD);
     - resultado (recibo do apagamento ou arquivo da exportação).
   - **Quem faz o quê** (decisão 1): gerente e admin registram e aprovam; atendente e leitor não veem.
   - **Apagar** vira só por solicitação. O botão "Anonimizar" do contato passa a abrir uma solicitação já preenchida. `POST /api/v1/contacts/:id/anonymize` passa a criar a solicitação e responde 202. Na prática, nada é apagado sem aprovação.
   - **Execução** em jobs, um por solicitação:
     - `lgpd.erase`: a cascata acima, numa transação, mais a mídia no Storage com nova tentativa. O recibo diz quantas linhas e arquivos limparam, por tabela, sem o conteúdo.
     - `lgpd.export`: um ZIP com JSON legível (contato, consentimento, leads, notas, tarefas, mensagens, recebimentos de captação) e a mídia que ainda existir. Fica no bucket privado `lgpd-exports` e é baixado por link assinado de 7 dias. Cada download fica na auditoria; o arquivo some em 7 dias.
     - `corrigir`: não tem job. A equipe corrige o contato pela tela e conclui a solicitação com uma nota. Serve de registro de que o pedido foi atendido.
   - O apagamento roda com `actor_kind = 'user'` (quem aprovou) e grava `lgpd.erased` em `auditEvent`, sem PII.
   - Tela **Configurações → LGPD**:
     - lista com o prazo (amarelo a 5 dias, vermelho vencido);
     - detalhe com aprovar/recusar, recibo e download;
     - no contato, a aba "LGPD" com o histórico de solicitações.
   - API: `GET/POST /api/v1/lgpd-requests`, `GET /api/v1/lgpd-requests/:id`, `POST …/:id/approve | reject | complete`, `GET …/:id/export` (redireciona para o link assinado).
2. **ADR 0025 — Produção: compose único na VPS, Supabase mínimo e Caddy.**
   - `infra/docker-compose.prod.yml` com:
     - **Postgres** (`supabase/postgres`, mesmas extensões do dev: pgvector etc.), só na rede interna;
     - **Auth** (GoTrue) e **Storage** (storage-api, arquivos em volume local), atrás do **Kong** do kit oficial do Supabase (traduz as chaves para JWT, como no dev);
     - **app** (`next start`, imagem `node:22-slim` multi-stage com `output: standalone`) e **worker** (mesma imagem, outro comando);
     - **WAHA** (versão fixada, sessões em volume) com webhook pela rede interna (`http://web:3000`);
     - **Caddy** com HTTPS automático (Let's Encrypt): `app.<domínio>` para o app e `/auth/v1`, `/storage/v1` para o Kong. Postgres, WAHA e Kong não ficam expostos;
     - **migrate** (serviço de uma vez): aplica `supabase/migrations` com o Supabase CLI (`db push`) antes de o app subir. O seed de dev **nunca** roda em produção;
     - **backup**: `pg_dump` diário + cópia do volume de arquivos em `/opt/vendzen/backups`; guarda 7 diários e 4 semanais. Fica só na VPS (decisão 4).
   - Fora do compose: Realtime, Studio, PostgREST e Edge Functions (o app não usa).
   - `infra/install.sh` (Ubuntu 24.04 limpa):
     - instala Docker e firewall (só 22, 80 e 443);
     - pergunta domínio, e-mail do Let's Encrypt e o SMTP (para os e-mails de login);
     - gera os segredos: `APP_SECRET`, `DATA_ENCRYPTION_KEY`, senha do banco, segredo JWT e as chaves derivadas, `WAHA_API_KEY`;
     - grava `/opt/vendzen/.env` (permissão 600) e sobe tudo;
     - no fim mostra o que guardar fora do servidor (a `DATA_ENCRYPTION_KEY`: sem ela os CPFs e as chaves de IA se perdem) e o comando para o primeiro platform admin (`pnpm admin:grant` via `docker compose exec`).
   - `infra/update.sh`: backup → pull/build → migrate → restart, com rollback para a imagem anterior se o healthcheck falhar.
   - Healthchecks em todos os serviços (`/api/health` já existe; o worker ganha um arquivo de batimento), `restart: unless-stopped` e rotação de log do Docker.
   - No boot de produção: recusa o provedor de IA `fake` (já recusado no uso) e confere que as variáveis obrigatórias existem.

---

## LGPD

### Banco (migration `…_lgpd.sql`)
| Tabela / mudança | Essencial |
|---|---|
| `lgpd_requests` | Campos da ADR 0024. RLS: gerente lê e cria; update só por RPC. Trigger de auditoria. Fixtures nos dois tenants. |
| `app.approve_lgpd_request(id)` / `app.reject_lgpd_request(id, motivo)` | Confere `has_role(manager)`, muda o status, enfileira o job (no mesmo commit). |
| `messages.media_status` | Ganha o valor `erased`. |
| `contacts.erased_at` | Marca o apagamento LGPD, diferente do `anonymized_at` antigo, que continua valendo para os já anonimizados. |
| `app.erase_contact(org, contact)` | Função `security definer` com a cascata do banco (tudo, menos o Storage). Chamada só pelo worker. |

### Testes
- **Banco**:
  - RLS e isolamento de `lgpd_requests`;
  - atendente não vê;
  - leitor e atendente não registram nem aprovam;
  - aprovar cria o job;
  - `erase_contact` não deixa o nome nem o telefone em nenhuma tabela, salvo `audit_log` (decisão 2) e `opt_outs` (hash). O teste procura o valor em todas as colunas de texto e jsonb do schema `public`.
- **Worker**:
  - exportação gera o ZIP com o JSON e a mídia;
  - apagamento limpa a mídia no Storage e reage bem a arquivo já apagado;
  - o recibo bate com o que foi limpo;
  - mensagem nova do mesmo número vira contato novo;
  - o STOP continua valendo.
- **E2E**: gerente registra "apagar" e aprova → o contato aparece "Contato anonimizado", as mensagens aparecem "Mensagem apagada (LGPD)" e o recibo é exibido (axe nas telas).

## Produção

### Entregas
- `apps/web/Dockerfile` (multi-stage, `output: "standalone"`), `apps/worker/Dockerfile`, `.dockerignore`.
- `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/kong.yml`, `infra/install.sh`, `infra/update.sh`, `infra/backup.sh`, `infra/.env.example`.
- `docs/operacao.md`: instalar, atualizar, restaurar backup, girar segredos, primeiro admin, o que fazer se a VPS sumir.

### Testes
- **CI/local**: `docker compose -f infra/docker-compose.prod.yml build` e um *smoke test* local com `tls internal` do Caddy (`https://vendzen.localhost`):
  - login;
  - criar organização;
  - subir mídia;
  - parear o WAHA (QR aparece).
- **Restaurar backup** num compose limpo e conferir contagens e um CPF decifrado.
- **VPS real**: o roteiro manual roda na VPS do dono (decisão 3).

### Roteiro manual (`docs/fases/fase-5c-verificacao.md`)
- LGPD: exportar, apagar e corrigir com o número real; conferir o ZIP; conferir que o WhatsApp do titular não recebe mais nada.
- Produção:
  - `install.sh` numa VPS limpa → HTTPS válido;
  - cadastro com e-mail de verdade;
  - parear o número;
  - captação pelo formulário com a URL pública;
  - IA respondendo;
  - `update.sh`;
  - restaurar o backup.

## Riscos
| Risco | Mitigação |
|---|---|
| Supabase self-host usa as chaves JWT antigas (`anon`/`service_role`), não as novas `sb_publishable`/`sb_secret` do dev | O app só lê strings. O `install.sh` gera as JWT, e a primeira tarefa da parte de produção é provar login e Storage com elas. |
| Apagamento parcial (o banco limpou, o Storage falhou) | O banco limpa numa transação; o Storage tem fila com nova tentativa, e a solicitação só conclui quando os dois terminam. O recibo mostra o pendente. |
| Perder a `DATA_ENCRYPTION_KEY` na VPS | O instalador manda guardar fora, o backup não leva o `.env`, e `docs/operacao.md` explica a recuperação. |
| Perder a VPS leva os backups junto (decisão 4) | `docs/operacao.md` mostra como baixar o backup mais recente (`scp`). Uma cópia externa pode entrar depois sem mudar o resto. |
| VPS pequena (2 GB) com Postgres, Next, worker e WAHA | Recomendo no mínimo 4 GB / 2 vCPU. Limites de memória por serviço no compose. |

## Fora desta fase (e onde fica)
- **Portal do titular** (o próprio titular abre o pedido por um link público com verificação) → Fase 9, "LGPD completa".
- Encarregado (DPO) e relatório de impacto → Fase 9.
- Atualização pela tela e área de platform admin completa → Fase 10.
- Sentry/observabilidade externa → Fase 10. Os logs já saem sem PII.
- Vários servidores, réplica do banco e CDN → depois do MVP.

## Pronto quando
1. Um pedido de apagamento aprovado deixa o contato, as mensagens, a mídia e os derivados da IA sem dado pessoal, com recibo.
2. Uma exportação gera o arquivo do titular.
3. `install.sh` numa VPS limpa sobe tudo com HTTPS, e o app funciona de ponta a ponta. Com isso, os 7 critérios do MVP (spec §9) estão cumpridos.
