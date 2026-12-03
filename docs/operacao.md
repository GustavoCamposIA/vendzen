# Operação do Leadify em produção

Manual de quem instala e cuida do Leadify numa VPS: instalar, atualizar, fazer backup e recuperar.
Decisões em [ADR 0025](adr/0025-producao-vps.md) e [ADR 0026](adr/0026-codigo-aberto-instalacao-propria.md).

> **O jeito mais fácil é com o Claude.** Na VPS, `cd /opt/leadify/app && ~/.local/bin/claude` e peça o
> que precisa ("quero instalar o Leadify", "atualizar o Leadify", "fazer backup", "o Leadify caiu"). Ele
> segue este manual (skills `instalar-leadify` e `operar-leadify`). O resto desta página é a referência
> dos comandos. Tudo roda com Docker Compose (`infra/docker-compose.prod.yml`):

| Serviço  | O que é                                                                  | Porta pública |
|----------|--------------------------------------------------------------------------|---------------|
| caddy    | HTTPS automático (Let's Encrypt), encaminha `/auth/v1`, `/storage/v1` e o app | 80, 443       |
| web      | Next.js (telas, `/api/v1`, webhooks)                                     | —             |
| worker   | fila `jobs` (WhatsApp, IA, automações, LGPD, backups de mídia)            | —             |
| db       | Postgres do Supabase (mesma versão do dev)                               | —             |
| auth     | Supabase Auth (login, convites, MFA)                                     | —             |
| storage  | Supabase Storage (mídia, anexos, conhecimento, exportações LGPD)         | —             |
| migrate  | aplica as migrations novas e sai                                          | —             |
| waha     | WhatsApp (WAHA, motor GOWS)                                              | —             |

Arquivos importantes na VPS:

- `/opt/leadify/app` — o código (clone do repositório).
- `/opt/leadify/.env` — **os segredos** (permissão 600). Gerado uma vez; nunca regenere numa
  instalação em uso.
- `/opt/leadify/backups/{daily,weekly}` — backups locais.
- `/var/log/leadify-backup.log` — log do backup diário.

Atalho usado abaixo (cole no terminal da VPS):

```bash
alias lfy='docker compose -f /opt/leadify/app/infra/docker-compose.prod.yml --env-file /opt/leadify/.env'
```

## 1. Instalar

Pré-requisitos:

- VPS Ubuntu 24.04 com **4 GB de RAM** ou mais, 2 vCPU e 40 GB de disco (x86_64; em ARM o app é
  compilado na VPS).
- Um domínio (ex.: `app.suaempresa.com.br`) com registro **A** apontando para o IP da VPS.
- Uma conta SMTP para os e-mails de login (Brevo, Amazon SES, Resend…).

Com o Claude (recomendado), veja o [README](../README.md#instalar-com-a-ajuda-do-claude):

```bash
ssh root@IP-DA-VPS
curl -fsSL https://raw.githubusercontent.com/gustavokeboy/leadify/main/infra/bootstrap.sh | sudo bash
cd /opt/leadify/app && ~/.local/bin/claude      # e peça: quero instalar o Leadify
```

Sem o Claude:

```bash
ssh root@IP-DA-VPS
git clone https://github.com/gustavokeboy/leadify.git /opt/leadify/app
bash /opt/leadify/app/infra/install.sh --check   # confere a VPS sem mudar nada
bash /opt/leadify/app/infra/install.sh           # pergunta domínio, e-mail do certificado e SMTP
```

O `install.sh` (oito etapas, numeradas na saída):

1. Confere a máquina: sistema, RAM, disco, portas 80/443 livres, internet e o DNS do domínio.
2. Instala o Docker.
3. Cria 4 GB de swap se a VPS tiver pouca memória e liga o firewall (só 22, 80 e 443).
4. Gera os segredos em `/opt/leadify/.env`.
5. Confere o DNS.
6. **Baixa as imagens prontas** da versão (GHCR) ou, se não houver, compila na VPS.
7. Sobe tudo e espera o app ficar saudável.
8. Numa instalação nova, **fecha o cadastro** (só a primeira conta cria a empresa; o resto entra por
   convite; use `--open-signup` para um SaaS aberto) e agenda o backup diário (03:30).

Sem perguntas (é assim que o Claude roda), os dados vão por parâmetro e a senha do SMTP por
`set-env.sh` numa outra janela (veja `install.sh --help`):

```bash
bash infra/install.sh --domain app.suaempresa.com.br --acme-email voce@suaempresa.com.br   --smtp-host smtp-relay.brevo.com --smtp-port 587 --smtp-user LOGIN --smtp-from 'Leadify <nao-responda@suaempresa.com.br>'
# para com o código 3 pedindo a senha: numa outra janela,
bash /opt/leadify/app/infra/set-env.sh --secret SMTP_PASS
bash infra/install.sh   # de novo; o resto já está gravado
```

Códigos de saída: `0` pronto · `2` a VPS não passou na conferência · `3` falta a senha do SMTP ·
`4` o app não ficou saudável. Ele pode ser rodado de novo: o `.env` existente nunca é trocado.

Se o HTTPS não sair, quase sempre é DNS: confira com `dig +short app.suaempresa.com.br` e veja
`lfy logs caddy`.

## 2. Primeiro administrador

1. Abra `https://SEU-DOMINIO/cadastrar`, crie a conta e confirme o e-mail. Numa instalação nova, a
   **primeira conta** cria a empresa; depois o cadastro fica só por convite (Configurações → Equipe).
   Para abrir o cadastro (SaaS), use `/admin/configuracoes`.
2. Na VPS, torne a conta administradora da plataforma:

   ```bash
   bash /opt/leadify/app/infra/admin-grant.sh voce@suaempresa.com.br
   # para tirar: ... admin-grant.sh voce@suaempresa.com.br --revoke
   ```

3. Entre de novo e ative o MFA (obrigatório para `/admin`).

**Guarde uma cópia do `/opt/leadify/.env` fora da VPS** (gerenciador de senhas). Sem a
`DATA_ENCRYPTION_KEY` os CPFs, os segredos de webhook e as chaves de IA ficam ilegíveis para sempre.

## 3. Atualizar

```bash
bash /opt/leadify/app/infra/update.sh --check   # há versão nova? (lista o que mudou)
bash /opt/leadify/app/infra/update.sh
```

Em ordem: backup → código novo (`main` do GitHub) → imagens daquela versão (baixadas do GHCR, ou
compiladas se ainda não houver) → migrations → app. Se o app novo não ficar saudável em 3 minutos, o
script volta para o código e as imagens anteriores e mostra os logs. Imagens de versões antigas são
apagadas (fica só a anterior).

Cada commit verde do `main` publica `ghcr.io/<dono>/<repo>-web` e `-worker` com a tag
`sha-<commit>`. As variáveis `LEADIFY_IMAGES` (outro registro) e `LEADIFY_BUILD=1` (sempre compilar)
mudam isso.

**As migrations não voltam.** Por isso toda migration tem de ser compatível com o código
anterior (regra para quem desenvolve):

- Adicionar coluna/tabela/função: pode.
- Renomear ou apagar coluna/tabela: em duas versões. Primeiro o código para de usar; na versão
  seguinte a migration apaga.
- Coluna nova `not null`: com `default`.
- Trocar o tipo de uma coluna: coluna nova + cópia + troca do código + remoção depois.

Se uma migration falhar, nada daquele arquivo fica aplicado (cada arquivo roda numa transação) e o
app antigo continua no ar. Veja `lfy logs migrate`.

## 4. Backup

Automático todo dia às 03:30 (`/etc/cron.d/leadify-backup`). Cada backup é uma pasta com:

| Arquivo             | Conteúdo                                                  |
|---------------------|-----------------------------------------------------------|
| `postgres.dump`     | o banco inteiro (dados, usuários do Auth, metadados do Storage) |
| `storage-data.tgz`  | os arquivos do Storage (mídia, anexos, conhecimento)       |
| `waha-sessions.tgz` | as sessões do WhatsApp (evita ler o QR de novo)            |
| `key.sha256`        | impressão digital da `DATA_ENCRYPTION_KEY` (não a chave)   |

O `.env` **não** vai no backup, de propósito: backup e chave juntos num arquivo baixado seriam um
vazamento completo. Guarde o `.env` no gerenciador de senhas (seção 2) e o backup em outro lugar.

Ficam os 7 últimos diários e os 4 últimos semanais (domingo). Backup na hora:

```bash
bash /opt/leadify/app/infra/backup.sh
tail -n 20 /var/log/leadify-backup.log    # o do cron
```

### Baixar uma cópia para o seu computador

O backup só fica na VPS. Se a VPS sumir, ele some junto. **Baixe uma cópia pelo menos uma vez por
semana** e guarde num lugar seguro (tem dados pessoais dos clientes: disco cifrado ou cofre; os CPFs e as
chaves de IA vão cifrados e só abrem com a `DATA_ENCRYPTION_KEY`).

No seu computador (PowerShell ou terminal):

```bash
# lista os backups
ssh root@IP-DA-VPS ls -1 /opt/leadify/backups/daily
# baixa o mais recente (troque o nome)
scp -r root@IP-DA-VPS:/opt/leadify/backups/daily/leadify-20261203-033000 .
```

## 5. Restaurar

Para voltar a VPS para um backup (apaga os dados atuais):

```bash
bash /opt/leadify/app/infra/restore.sh /opt/leadify/backups/daily/leadify-20261203-033000
```

O script:

1. Confere se a `DATA_ENCRYPTION_KEY` do `.env` em uso é a mesma da época do backup.
2. Pede para você digitar `RESTAURAR`.
3. Confere se o dump abre, anota os **apagamentos LGPD** já concluídos no banco atual e faz um
   backup do estado atual (por segurança).
4. Para tudo, recria o banco do zero e restaura o banco e os arquivos.
5. **Reaplica** os apagamentos anotados: se o backup for de antes deles, o titular voltaria. O worker
   apaga de novo em instantes, e cada um aparece em **Configurações → LGPD** como "Reaplicado depois
   da restauração de um backup".
6. Sobe tudo de novo.

Depois de restaurar, mensagens que chegaram no WhatsApp entre o backup e agora não estão no
Leadify (ficam só no celular).

## 6. A VPS sumiu (recuperação do zero)

Você precisa de: um backup baixado (seção 4) e a cópia do `.env` do gerenciador de senhas.

1. Crie a VPS nova e aponte o DNS do domínio para o IP novo.
2. Instale o código e coloque o `.env` antigo **antes** do `install.sh` (assim ele não gera
   segredos novos):

   ```bash
   git clone https://github.com/gustavokeboy/leadify.git /opt/leadify/app
   mkdir -p /opt/leadify && chmod 700 /opt/leadify
   # do seu computador: o .env guardado →  scp leadify.env root@IP-NOVO:/opt/leadify/.env
   # e a pasta do backup               →  scp -r leadify-AAAAMMDD-HHMMSS root@IP-NOVO:/opt/leadify/
   chmod 600 /opt/leadify/.env
   bash /opt/leadify/app/infra/install.sh
   ```

3. Restaure:

   ```bash
   bash /opt/leadify/app/infra/restore.sh /opt/leadify/leadify-AAAAMMDD-HHMMSS
   ```

4. Entre no app, confira as conexões de WhatsApp (se alguma pedir QR, leia de novo) e mande uma
   mensagem de teste.
5. **LGPD**: aqui não há banco atual para o script anotar os apagamentos. Se algum titular foi apagado
   depois da data do backup, registre e aprove o apagamento de novo em **Configurações → LGPD**. A
   lista de solicitações concluídas, que você vê na tela, é o seu controle. Anote as de apagamento
   ao baixar o backup.

## 7. Trocar segredos

Faça um backup antes. Para o e-mail, o domínio e ajustes do worker use o `set-env.sh`, que grava sem
abrir o arquivo e recria os serviços:

```bash
bash infra/set-env.sh SMTP_HOST smtp.novo.com     # valores comuns (LEADIFY_DOMAIN, SMTP_*, LOG_LEVEL, WORKER_CONCURRENCY)
bash infra/set-env.sh --secret SMTP_PASS          # senha: digitada sem aparecer
bash infra/set-env.sh --check SMTP_PASS           # está preenchida? (sem mostrar)
```

Os outros segredos abaixo se trocam editando o `.env` à mão e rodando `lfy up -d` em seguida.

| Segredo               | Pode trocar?                       | Efeito                                         |
|-----------------------|------------------------------------|------------------------------------------------|
| `SMTP_*`              | sim                                | só os e-mails                                  |
| `WAHA_API_KEY`        | sim                                | nenhum (web, worker e WAHA leem do mesmo `.env`) |
| `APP_SECRET`          | evite                              | invalida os códigos de recuperação do MFA (cada pessoa gera novos) |
| `JWT_SECRET` + `ANON_KEY` + `SERVICE_ROLE_KEY` | sim, os três juntos (gere com `gen-env.sh` num arquivo temporário e copie as três linhas) | todo mundo precisa entrar de novo; tokens `tok_…` da API continuam valendo |
| `POSTGRES_PASSWORD`   | com cuidado                        | precisa trocar no banco também (`alter role … password`) para `postgres`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`, `authenticator` |
| `DATA_ENCRYPTION_KEY` | **não**                            | sem recifrar, perde os CPFs, os segredos de webhook e as chaves de IA |

Chave de IA de uma empresa (Anthropic/AIsa/OpenAI) não está no `.env`: o administrador da empresa
troca na tela de configurações da IA.

## 8. Dia a dia

```bash
lfy ps                       # estado dos serviços (web e worker devem estar "healthy")
lfy logs -f --tail 100 web   # logs do app
lfy logs -f --tail 100 worker
lfy restart worker           # reinicia só o worker
df -h /                      # disco (mídia e backups crescem)
du -sh /opt/leadify/backups
```

- O worker grava um sinal de vida a cada volta; se travar, o Docker marca `unhealthy`.
- Mídia do WhatsApp é limpa pelo job `media.cleanup`; exportações LGPD somem em 7 dias
  (`lgpd.cleanup`); traces da IA em 90 dias.
- Atualizações do Ubuntu: `apt upgrade` de vez em quando e `reboot` se pedir (os serviços voltam
  sozinhos, `restart: unless-stopped`).

## 9. Solicitações LGPD

Em **Configurações → LGPD (titulares)** o gerente registra o pedido do titular (exportar, apagar,
corrigir), aprova ou recusa. Exportar gera um ZIP (dados + mídias) que fica 7 dias para baixar;
apagar remove mensagens, mídias, notas, anexos e identificadores do contato e deixa um recibo. O
`audit_log` fica intacto (obrigação legal), mas sem o conteúdo apagado. Prazo legal: 15 dias.
Detalhes em [ADR 0024](adr/0024-lgpd-titulares.md).
