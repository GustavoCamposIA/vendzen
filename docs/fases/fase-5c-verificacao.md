# Fase 5c — LGPD do titular e produção com HTTPS · Roteiro de verificação manual

> Parte A (LGPD) roda no dev: o pré-requisito é o da [Fase 3a](fase-3a-verificacao.md) (`pnpm db:start`,
> `pnpm env:local`, `pnpm waha:start`, `pnpm dev` e um número pareado em **Canais → Conexões**).
> Senha de todos os usuários de teste: `Leadify-dev-123`.
> Parte B (produção) roda na **sua VPS**, seguindo [docs/operacao.md](../operacao.md).
> Decisões: [ADR 0024](../adr/0024-lgpd-titulares.md) (LGPD) e [ADR 0025](../adr/0025-producao-vps.md) (produção).

## 0. Testes automáticos (antes de tudo)
- [ ] `pnpm lint && pnpm typecheck && pnpm test` passam. Em `@leadify/core`: esquemas da solicitação, prazo em dias.
- [ ] `pnpm test:db` passa.
  - **Banco** (`packages/db/test/lgpd.test.ts`):
    - gerente lê e registra, atendente e leitor não, sem cruzar empresas;
    - `export_path` sem SELECT para a tela;
    - aprovar enfileira o job no mesmo commit; recusar exige motivo; `corrigir` não se aprova;
    - `erase_contact` não deixa o nome, o telefone nem o e-mail do titular em **nenhuma** coluna de texto/jsonb do schema `public`, salvo `audit_log` e `opt_outs`;
    - a auditoria da cascata grava só "[apagado – LGPD]".
  - `packages/db/test/whatsapp.test.ts` agora cria a conexão com as mesmas colunas da tela (achado do smoke test: faltava o grant de `default_sector_id`).
  - **Worker** (`apps/worker/test/lgpd.test.ts`):
    - a exportação gera o ZIP com `dados.json`, mídia e `LEIA-ME.txt`;
    - o apagamento limpa o Storage, aguenta arquivo já apagado, roda de novo sem estragar, mantém o STOP;
    - o mesmo número escrevendo de novo vira contato novo.
  - O banco precisa estar **só com o seed** (`pnpm db:reset`): os testes de carteira e conversas contam linhas (conversas reais do seu celular atrapalham).
- [ ] `pnpm test:e2e` (`e2e/lgpd.spec.ts`):
  - gerente exporta e apaga;
  - a API de anonimizar só registra (202);
  - atendente não vê a tela;
  - axe nas telas.

## A. LGPD (dev, com o seu celular)
Como `gerente@sorriso.test`:
1. **Configurações → LGPD (titulares)** aparece no menu. Como `atendente@sorriso.test` ela não aparece, e a URL dá **Acesso negado**.
2. O seed tem uma solicitação **Exportar** do Carlos, **Aberta**, com o prazo em dias.
3. **Exportar** (use um contato seu, com conversa real e uma foto recebida):
   - na página do contato, **Solicitação LGPD do titular** → "Cópia dos dados" → **Registrar solicitação**. Abre o detalhe, com o prazo de 15 dias;
   - **Aprovar e gerar arquivo** → em segundos **Concluída**, e o card **Arquivo do titular** mostra até quando vale;
   - **Baixar os dados (ZIP)**: o ZIP tem `dados.json` (em português, com as mensagens) e a foto em `midia/`;
   - em **Auditoria** aparece `lgpd.export_downloaded`.
4. **Corrigir**: registre "Correção", corrija o contato pela tela e **Concluir** com uma nota. Recusar sem motivo não deixa.
5. **Apagar** (com o seu próprio número, como titular de teste):
   - registre "Apagar", **Aprovar e apagar** e confirme;
   - em segundos, **Concluída**, com o **Recibo do apagamento** (mensagens, conversas, arquivos de mídia…);
   - o contato aparece "Contato anonimizado" com o selo **Dados apagados (LGPD)**;
   - na inbox, as mensagens mostram "Mensagem apagada (LGPD)", sem a foto;
   - os leads continuam no funil, com "Contato anonimizado" no título;
   - na página do contato, o card **Solicitações LGPD** lista as três, com link para cada uma.
6. Mande uma mensagem nova do mesmo celular: ela cria um **contato novo** (o antigo não volta).
   - Se você tinha mandado **SAIR** antes, nada é enviado para esse número (o STOP continua).
7. API (token de gerente): `POST /api/v1/contacts/{id}/anonymize` responde **202** com `lgpd_request`, e nada é apagado antes da aprovação.

## B. Produção (na sua VPS)
### Já verificado no smoke test local (`tls internal`, 2026-12-03)
- [x] build das imagens; `migrate` aplica as 12 migrations num banco vazio e depois só a nova;
- [x] grants, grants por coluna, ACL de funções, RLS, políticas e *default privileges* idênticos ao dev;
- [x] `/api/health`, Auth e Storage pelo Caddy; cadastro → criar organização → sair → entrar;
- [x] importação de CSV processada pelo worker; arquivo na base de conhecimento salvo no Storage e indexado;
- [x] conexão nova mostra o QR do WAHA;
- [x] `admin-grant.sh`; `backup.sh` com rotação; `restore.sh` volta contagens, arquivos e grants exatamente como estavam.

Para repetir no seu PC (precisa das portas livres ou de um override com outra porta):
1. Rode `bash infra/gen-env.sh <pasta>/.env leadify.localhost internal`.
2. Acrescente ao `.env` gerado:
   - `LEADIFY_AUTOCONFIRM=true`;
   - `LEADIFY_EXTRA_CA=/smoke-ca.crt`;
   - um `SMTP_HOST` qualquer.
3. Suba o compose.
4. Copie o `root.crt` da CA do Caddy (`docker cp <caddy>:/data/caddy/pki/authorities/local/root.crt .`).
5. Monte esse arquivo em `web` e `worker` como `/smoke-ca.crt`, com um override, e recrie os dois.

### Na VPS (você roda; eu acompanho)
1. [ ] DNS: registro **A** do domínio para o IP da VPS.
2. [ ] `bash /opt/leadify/app/infra/install.sh`:
   - responda domínio, e-mail e SMTP;
   - termina com "Leadify no ar" e `https://SEU-DOMINIO` abre com **cadeado válido**.
3. [ ] Guarde o `/opt/leadify/.env` no gerenciador de senhas.
4. [ ] Cadastro com o seu e-mail real: chega o e-mail de confirmação (no layout do Leadify), o link confirma e leva a criar a organização.
5. [ ] `bash infra/admin-grant.sh voce@…`, ative o MFA e abra `/admin`.
6. [ ] **Canais → Conexões → Conectar número**: leia o QR com o celular e troque mensagens nos dois sentidos (com mídia).
7. [ ] Captação: gere a URL de uma fonte, mande um `curl` pela internet e confira o lead.
8. [ ] IA: cadastre a chave (você cola), publique um agente e veja-o responder.
9. [ ] De fora da VPS:
   - `curl -I http://SEU-DOMINIO` redireciona para HTTPS;
   - as portas 5432, 3000, 9999 e 5000 **não** respondem (`nc -zv SEU-IP 5432`).
10. [ ] `bash infra/backup.sh`, depois `ls /opt/leadify/backups/daily`. Baixe a pasta com `scp` (operacao.md §4).
11. [ ] `bash infra/update.sh` (sem mudanças: deve terminar "Atualizado").
12. [ ] `bash infra/restore.sh <pasta do backup do passo 10>` → digite `RESTAURAR` → o app volta, o login funciona e o WhatsApp continua pareado.
13. [ ] Dia seguinte: `/var/log/leadify-backup.log` mostra o backup das 03:30 com "ok".

## Pronto quando
- Os itens de A passam com o seu número.
- B roda inteiro na VPS com HTTPS válido. Com isso os 7 critérios do MVP (spec §9) ficam cumpridos.
