# ADR 0025 — Produção numa VPS: um compose, Supabase mínimo e Caddy

- Status: aceito (2026-12-03), Fase 5c.

## Contexto
O Vendzen é SaaS hospedado pelo dono (ADR 0006). O critério do MVP (spec §9) é "`docker compose up`
(ou instalador) sobe tudo com HTTPS numa VPS limpa".

No dev, o Supabase local (CLI) sobe uns 12 contêineres. O app usa só:
- Postgres;
- Auth (GoTrue);
- Storage.

O app **não usa** Realtime, PostgREST, Studio, Edge Functions nem Kong. O tempo real é próprio
(ADR 0011), e o navegador nunca fala com o Supabase direto: tudo passa pelo servidor do Next.

O dono tem uma VPS e um domínio. Ele roda os comandos, e o backup fica na própria VPS.

## Decisão
1. **Um compose** (`infra/docker-compose.prod.yml`, projeto `vendzen`) com:

   | Serviço | O que roda |
   |---|---|
   | `db` | `supabase/postgres` na mesma versão do dev (`17.12.0.006`, com pgvector etc.) |
   | `auth` | GoTrue `v2.199.0` |
   | `storage` | `storage-api` `v1.103.0`, arquivos num volume local |
   | `migrate` | aplica as migrations e sai |
   | `web` e `worker` | imagens do app |
   | `waha` | `gows-2026.11.1`, sessões em volume |
   | `caddy` | HTTPS |

   - **Só o Caddy publica portas** (80/443). Banco, Auth, Storage e WAHA ficam na rede interna. O
     Docker publica por fora do ufw, por isso nenhum outro serviço tem `ports`.
   - Healthcheck em todos, `restart: unless-stopped` e log do Docker com rotação (10 MB × 5).
2. **Sem Kong.** O Caddy encaminha `/auth/v1/*` → `auth:9999` e `/storage/v1/*` → `storage:5000`
   (tirando o prefixo), e o resto → `web:3000`. Tudo no mesmo domínio.
   - As chaves são as JWT clássicas (`anon` / `service_role`, HS256 com `JWT_SECRET`), que Auth e
     Storage validam sozinhos. O app só lê strings, então tanto faz o formato da chave do dev.
   - O app chama o Auth e o Storage pelo endereço público. Dentro da rede, o Caddy tem um **alias
     igual ao domínio**, e o tráfego não sai da VPS.
3. **Migrations sem o Supabase CLI.** `infra/db/migrate.sh` roda no serviço `migrate`:
   - usa a mesma tabela do CLI (`supabase_migrations.schema_migrations`);
   - cada arquivo vai numa transação junto com o registro dele;
   - o seed de dev **nunca** roda em produção;
   - antes, aplica `infra/db/privileges.sql`, que é o equivalente ao `auto_expose_new_tables = false`
     do dev: tabela nova não ganha grant automático.
   - **O smoke test confirmou** que grants, grants por coluna, ACL de funções, RLS e políticas ficam
     idênticos ao dev (comparação de ~5 mil linhas).
   - Ordem de subida: o `migrate` espera o Auth e o Storage ficarem saudáveis, porque as nossas
     migrations criam triggers em `auth.users`. `web` e `worker` esperam o `migrate` terminar com
     sucesso.
4. **Uma imagem multi-stage** (`infra/Dockerfile`, alvos `web` e `worker`):
   - `web`: Next em `output: "standalone"` (ligado por `VENDZEN_STANDALONE`), `node:22-slim`, usuário
     sem root;
   - `worker`: roda o TypeScript com `tsx`, como no dev;
   - o worker grava um arquivo de batimento a cada volta, e o healthcheck confere esse arquivo.
5. **Segredos** gerados uma vez por `infra/gen-env.sh` em `/opt/vendzen/.env` (permissão 600):
   `POSTGRES_PASSWORD`, `JWT_SECRET` + as duas JWT, `APP_SECRET`, `DATA_ENCRYPTION_KEY`,
   `WAHA_API_KEY` e o SMTP.
   - O script nunca sobrescreve um arquivo existente.
   - Em produção o e-mail precisa ser confirmado (`GOTRUE_MAILER_AUTOCONFIRM=false`). Os modelos de
     e-mail do repositório são servidos pelo Caddy numa porta interna (`:8088`).
6. **Scripts de operação** (`docs/operacao.md`):
   - `install.sh`: Ubuntu 24.04 limpa → Docker, ufw, perguntas, `.env`, build, subida, cron do backup;
   - `update.sh`: backup → `git pull` → imagens novas (as atuais viram `:rollback`) → migrations →
     app. Se não ficar saudável, volta imagens e código;
   - `backup.sh`: `pg_dump -Fc` + tar dos volumes do Storage e das sessões do WAHA. Guarda 7 diários
     e 4 semanais. O `.env` **não** vai junto: só a impressão digital da `DATA_ENCRYPTION_KEY`, para o
     restore conferir;
   - `restore.sh`: confere a chave, anota os apagamentos LGPD concluídos, faz um backup do estado
     atual e recria o volume do banco. Zera os *default privileges* da imagem
     (`infra/db/reset-default-acl.sql`), roda o `pg_restore`, **reaplica os apagamentos**
     (`infra/db/reapply-erasures.sql`: solicitação aprovada + `lgpd.erase`, porque um backup antigo
     traria o titular de volta) e põe os arquivos de volta;
   - `admin-grant.sh`: primeiro platform admin.
7. **Teste local** com `tls internal` do Caddy:
   - um override monta só o `root.crt` público da CA do Caddy no app (`NODE_EXTRA_CA_CERTS`);
   - o app nunca monta o volume do Caddy, que tem a chave privada do certificado.

## Desvios do plano
- **Sem Kong**: o plano previa o Kong do kit oficial. Ele só traduziria chave → JWT, e as chaves JWT
  clássicas já fazem isso. É um contêiner e uma configuração a menos.
- **Um Dockerfile** com dois alvos, em vez de `apps/web/Dockerfile` + `apps/worker/Dockerfile`.
- **`migrate.sh` próprio** em vez do `supabase db push`. O CLI precisa de Docker dentro do contêiner ou
  de mais uma imagem grande. O script usa a mesma tabela de controle, então dá para trocar depois.
- **Backup pelo cron do host** (`/etc/cron.d/vendzen-backup`) em vez de um serviço no compose. Ele
  precisa do `docker` do host para copiar volumes, e o cron já existe na VPS.
- **`restore.sh` e `admin-grant.sh`** a mais.
- **O backup não leva o `.env`** (como dizia a tabela de riscos do plano): leva só a impressão digital
  da chave.

## Achados do smoke test (corrigidos nesta fase)
- `channel_sessions.default_sector_id` estava sem grant de INSERT desde a Fase 3b. "Conectar número"
  falhava com 42501 em toda organização nova (migration `20261210000200`).
- `pnpm admin:grant` lia `auth.users` como `service_role`, que não tem grant ali. Passou a ler
  `profiles`.
- O `backup.sh` apagava o próprio backup enquanto a pasta `weekly/` estivesse vazia: o `ls` sem
  resultado disparava o trap. A rotação passou para `find`, e o trap sai depois de o dump ser
  conferido.
- O `pg_restore --clean` sobre um banco em uso não consegue largar as partições do `audit_log`. Num
  volume novo, as tabelas herdariam os grants largos da imagem do Supabase (inclusive SELECT em
  `api_key_enc`), e o dump não os retiraria. Daí o volume recriado + `reset-default-acl.sql`.
  Comparado com o dev depois do restore: idêntico.

## Consequências
- A instalação inteira cabe numa VPS de 4 GB e 2 vCPU. O Postgres é o mesmo do dev, então o que passa
  no `pnpm test:db` vale em produção.
- Toda migration precisa ser compatível com o código anterior: o `update.sh` volta as imagens, mas não
  as migrations (regra em `docs/operacao.md`).
- Trocar `DATA_ENCRYPTION_KEY` perde dados cifrados. Trocar `JWT_SECRET` derruba as sessões. O dono
  guarda o `.env` fora da VPS.
- Backup só na VPS (decisão do dono): se a VPS sumir, vale a última cópia que ele baixou. Uma cópia
  externa automática (S3/B2) pode entrar depois, sem mudar o resto.
- A imagem do worker tem ~2 GB, porque leva todas as dependências do monorepo. Enxugar com
  `pnpm deploy --prod` fica para a Fase 10.
