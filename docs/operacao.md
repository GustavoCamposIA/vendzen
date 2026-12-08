# Operação do Vendzen em produção

Manual de quem instala e cuida do Vendzen numa VPS: instalar, atualizar, fazer backup e recuperar.
Decisões em [ADR 0025](adr/0025-producao-vps.md) e [ADR 0026](adr/0026-codigo-aberto-instalacao-propria.md).

> **O jeito mais fácil é com o Claude.** Na VPS, `cd /opt/vendzen/app && ~/.local/bin/claude` e peça o
> que precisa ("quero instalar o Vendzen", "atualizar o Vendzen", "fazer backup", "o Vendzen caiu"). Ele
> segue este manual (skills `instalar-vendzen` e `operar-vendzen`). O resto desta página é a referência
> dos comandos. Tudo roda com Docker Compose (`infra/docker-compose.prod.yml`):

| Serviço  | O que é                                                                  | Porta pública |
|----------|--------------------------------------------------------------------------|---------------|
| caddy    | HTTPS automático (Let's Encrypt), encaminha `/auth/v1`, `/storage/v1` e o app | 80, 443       |
| web      | Next.js (telas, `/api/v1`, webhooks)                                     | —             |
| worker   | fila `jobs` (WhatsApp, IA, automações, agenda, LGPD, backups de mídia)    | —             |
| db       | Postgres do Supabase (mesma versão do dev)                               | —             |
| auth     | Supabase Auth (login, convites, MFA)                                     | —             |
| storage  | Supabase Storage (mídia, anexos, conhecimento, exportações LGPD)         | —             |
| migrate  | aplica as migrations novas e sai                                          | —             |
| waha     | WhatsApp (WAHA, motor GOWS)                                              | —             |

Arquivos importantes na VPS:

- `/opt/vendzen/app` — o código (clone do repositório).
- `/opt/vendzen/.env` — **os segredos** (permissão 600). Gerado uma vez; nunca regenere numa
  instalação em uso.
- `/opt/vendzen/backups/{daily,weekly,kept}` — backups locais (`kept` = guardados pela tela, fora da rotação).
- `/var/log/vendzen-backup.log` — log do backup diário.

Atalho usado abaixo (cole no terminal da VPS):

```bash
alias vzn='docker compose -f /opt/vendzen/app/infra/docker-compose.prod.yml --env-file /opt/vendzen/.env'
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
curl -fsSL https://claude.ai/install.sh | bash          # instalador oficial do Claude Code
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
mkdir -p /opt/vendzen && chmod 700 /opt/vendzen && cd /opt/vendzen && claude
```

Depois do login, cole o prompt de instalação do README. Ele manda o Claude clonar o repositório em
`/opt/vendzen/app` e seguir o roteiro `.claude/skills/instalar-vendzen/SKILL.md`.

Sem o Claude:

```bash
ssh root@IP-DA-VPS
git clone https://github.com/GustavoCamposIA/vendzen.git /opt/vendzen/app
bash /opt/vendzen/app/infra/install.sh --check   # confere a VPS sem mudar nada
bash /opt/vendzen/app/infra/install.sh           # pergunta domínio, e-mail do certificado e SMTP
```

O `install.sh` (oito etapas, numeradas na saída):

1. Confere a máquina: sistema, RAM, disco, portas 80/443 livres, internet e o DNS do domínio.
2. Instala o Docker.
3. Cria 4 GB de swap se a VPS tiver pouca memória e liga o firewall (só 22, 80 e 443).
4. Gera os segredos em `/opt/vendzen/.env`.
5. Confere o DNS.
6. **Baixa as imagens prontas** da versão (GHCR) ou, se não houver, compila na VPS.
7. Sobe tudo e espera o app ficar saudável.
8. Numa instalação nova, **fecha o cadastro** (só a primeira conta cria a empresa; o resto entra por
   convite; use `--open-signup` para um SaaS aberto) e agenda o backup diário (03:30).

Sem perguntas (é assim que o Claude roda), os dados vão por parâmetro e a senha do SMTP por
`set-env.sh` numa outra janela (veja `install.sh --help`):

```bash
bash infra/install.sh --domain app.suaempresa.com.br --acme-email voce@suaempresa.com.br   --smtp-host smtp-relay.brevo.com --smtp-port 587 --smtp-user LOGIN --smtp-from 'Vendzen <nao-responda@suaempresa.com.br>'
# para com o código 3 pedindo a senha: numa outra janela,
bash /opt/vendzen/app/infra/set-env.sh --secret SMTP_PASS
bash infra/install.sh   # de novo; o resto já está gravado
```

Códigos de saída: `0` pronto · `2` a VPS não passou na conferência · `3` falta a senha do SMTP ·
`4` o app não ficou saudável. Ele pode ser rodado de novo: o `.env` existente nunca é trocado.

Se o HTTPS não sair, quase sempre é DNS: confira com `dig +short app.suaempresa.com.br` e veja
`vzn logs caddy`.

## 2. Primeiro administrador

1. Abra `https://SEU-DOMINIO/cadastrar`, crie a conta e confirme o e-mail. Numa instalação nova, a
   **primeira conta** cria a empresa; depois o cadastro fica só por convite (Configurações → Equipe).
   Para abrir o cadastro (SaaS), use `/admin/configuracoes`.
2. Na VPS, torne a conta administradora da plataforma:

   ```bash
   bash /opt/vendzen/app/infra/admin-grant.sh voce@suaempresa.com.br
   # para tirar: ... admin-grant.sh voce@suaempresa.com.br --revoke
   ```

3. Entre de novo e ative o MFA (obrigatório para `/admin`).

**Guarde uma cópia do `/opt/vendzen/.env` fora da VPS** (gerenciador de senhas). Sem a
`DATA_ENCRYPTION_KEY` os CPFs, os segredos de webhook e as chaves de IA ficam ilegíveis para sempre.

## 3. Atualizar

```bash
bash /opt/vendzen/app/infra/update.sh --check   # há versão nova? (lista o que mudou)
bash /opt/vendzen/app/infra/update.sh
```

Em ordem: backup → código novo (`main` do GitHub) → imagens daquela versão (baixadas do GHCR, ou
compiladas se ainda não houver) → migrations → app. Se o app novo não ficar saudável em 3 minutos, o
script volta para o código e as imagens anteriores e mostra os logs. Imagens de versões antigas são
apagadas (fica só a anterior).

Cada commit verde do `main` publica `ghcr.io/<dono>/<repo>-web` e `-worker` com a tag
`sha-<commit>`. As variáveis `VENDZEN_IMAGES` (outro registro) e `VENDZEN_BUILD=1` (sempre compilar)
mudam isso.

**As migrations não voltam.** Por isso toda migration tem de ser compatível com o código
anterior (regra para quem desenvolve):

- Adicionar coluna/tabela/função: pode.
- Renomear ou apagar coluna/tabela: em duas versões. Primeiro o código para de usar; na versão
  seguinte a migration apaga.
- Coluna nova `not null`: com `default`.
- Trocar o tipo de uma coluna: coluna nova + cópia + troca do código + remoção depois.

Se uma migration falhar, nada daquele arquivo fica aplicado (cada arquivo roda numa transação) e o
app antigo continua no ar. Veja `vzn logs migrate`.

### Pela tela (Admin → Atualizações)

Quem é admin da plataforma atualiza dentro do Vendzen, em **Admin → Atualizações** (ADR 0034). A
tela mostra a versão em uso, a mais nova, o que muda, se mexe no banco e se vai compilar. Os botões
são **Verificar agora** e **Atualizar agora**; a atualização roda o mesmo `update.sh` acima.
- Quando há versão nova, aparece "Atualização disponível" na barra lateral. Ninguém recebe e-mail.
- Nada atualiza sozinho.

Quem faz o trabalho na VPS é o **vigia** (`infra/vigia.sh`), que o cron roda a cada minuto, fora dos
contêineres. O app só deixa o pedido no banco. O vigia também verifica sozinho uma vez por dia, às 4h.

```bash
sudo bash /opt/vendzen/app/infra/vigia.sh --install   # instala (o install.sh já faz; numa VPS antiga, uma vez)
sudo bash /opt/vendzen/app/infra/vigia.sh --status    # estado e últimos pedidos
tail -n 50 /var/log/vendzen-vigia.log                 # o que o vigia fez
ls -t /var/log/vendzen-update-*.log | head -1         # registro da última atualização
```

- Enquanto o app reinicia (1 a 2 minutos), quem abrir o Vendzen vê "Atualizando o Vendzen", e a
  página volta sozinha.
- **"Sem sinal do vigia"** na tela:
  - confira `ls /etc/cron.d/vendzen-vigia` e `systemctl status cron`;
  - rode `vigia.sh --install` de novo.
- **"Voltou para a versão anterior":** a versão nova não subiu. O registro mostra o motivo, e o
  sistema continua na versão antiga.
- **"Interrompida no meio":** a VPS reiniciou durante a atualização. Confira a versão em uso
  (`git -C /opt/vendzen/app log -1 --oneline` e `vzn ps`) antes de tentar de novo.

## 4. Backup

Automático todo dia às 03:30 (`/etc/cron.d/vendzen-backup`). Cada backup é uma pasta com:

| Arquivo             | Conteúdo                                                  |
|---------------------|-----------------------------------------------------------|
| `postgres.dump`     | o banco inteiro (dados, usuários do Auth, metadados do Storage) |
| `storage-data.tgz`  | os arquivos do Storage (mídia, anexos, conhecimento)       |
| `waha-sessions.tgz` | as sessões do WhatsApp (evita ler o QR de novo)            |
| `key.sha256`        | impressão digital da `DATA_ENCRYPTION_KEY` (não a chave)   |

O `.env` **não** vai no backup, de propósito: backup e chave juntos num arquivo baixado seriam um
vazamento completo. Guarde o `.env` no gerenciador de senhas (seção 2) e o backup em outro lugar.

Ficam os 7 últimos diários e os 4 últimos semanais (domingo). O semanal é a mesma cópia do diário de
domingo (links, sem ocupar espaço a mais). Backup na hora:

```bash
bash /opt/vendzen/app/infra/backup.sh
tail -n 20 /var/log/vendzen-backup.log    # o do cron
```

### Ver o espaço, apagar e guardar pela tela

Em **Admin → Backups** (só o admin da plataforma) você vê o disco da VPS (total, livre e quanto os
backups ocupam) e a lista de backups, com o tamanho de cada um e quanto o disco ganha apagando.

- **Apagar**: marque os backups e clique em **Apagar selecionados**. Não dá para desfazer. O mais novo
  e o completo mais novo nunca podem ser apagados. Apagar só o diário ou só o semanal de um domingo não
  libera espaço: são a mesma cópia (a tela avisa).
- **Guardar**: tira o backup da rotação (vai para `/opt/vendzen/backups/kept`) e ele fica até você
  apagar. Bom para manter o backup de antes de uma mudança grande.

Quem apaga e guarda é o vigia (o mesmo das atualizações, cron a cada minuto, ADR 0041): o pedido é
feito em até 1 minuto. Para ver o que ele fez: `bash /opt/vendzen/app/infra/vigia.sh --status`.

### Baixar uma cópia para o seu computador

O backup só fica na VPS. Se a VPS sumir, ele some junto. **Baixe uma cópia pelo menos uma vez por
semana** e guarde num lugar seguro (tem dados pessoais dos clientes: disco cifrado ou cofre; os CPFs e as
chaves de IA vão cifrados e só abrem com a `DATA_ENCRYPTION_KEY`).

No seu computador (PowerShell ou terminal):

```bash
# lista os backups (guardados em kept)
ssh root@IP-DA-VPS ls -1 /opt/vendzen/backups/daily /opt/vendzen/backups/kept
# baixa o mais recente (troque o nome)
scp -r root@IP-DA-VPS:/opt/vendzen/backups/daily/vendzen-20261203-033000 .
```

## 5. Restaurar

Para voltar a VPS para um backup (apaga os dados atuais):

```bash
bash /opt/vendzen/app/infra/restore.sh /opt/vendzen/backups/daily/vendzen-20261203-033000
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
Vendzen (ficam só no celular).

## 6. A VPS sumiu (recuperação do zero)

Você precisa de: um backup baixado (seção 4) e a cópia do `.env` do gerenciador de senhas.

1. Crie a VPS nova e aponte o DNS do domínio para o IP novo.
2. Instale o código e coloque o `.env` antigo **antes** do `install.sh` (assim ele não gera
   segredos novos):

   ```bash
   git clone https://github.com/GustavoCamposIA/vendzen.git /opt/vendzen/app
   mkdir -p /opt/vendzen && chmod 700 /opt/vendzen
   # do seu computador: o .env guardado →  scp vendzen.env root@IP-NOVO:/opt/vendzen/.env
   # e a pasta do backup               →  scp -r vendzen-AAAAMMDD-HHMMSS root@IP-NOVO:/opt/vendzen/
   chmod 600 /opt/vendzen/.env
   bash /opt/vendzen/app/infra/install.sh
   ```

3. Restaure:

   ```bash
   bash /opt/vendzen/app/infra/restore.sh /opt/vendzen/vendzen-AAAAMMDD-HHMMSS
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
bash infra/set-env.sh SMTP_HOST smtp.novo.com     # valores comuns (VENDZEN_DOMAIN, SMTP_*, LOG_LEVEL, WORKER_CONCURRENCY)
bash infra/set-env.sh --secret SMTP_PASS          # senha: digitada sem aparecer
bash infra/set-env.sh --check SMTP_PASS           # está preenchida? (sem mostrar)
```

Os outros segredos abaixo se trocam editando o `.env` à mão e rodando `vzn up -d` em seguida.

| Segredo               | Pode trocar?                       | Efeito                                         |
|-----------------------|------------------------------------|------------------------------------------------|
| `SMTP_*`              | sim                                | só os e-mails                                  |
| `WAHA_API_KEY`        | sim                                | nenhum (web, worker e WAHA leem do mesmo `.env`) |
| `APP_SECRET`          | evite                              | invalida os códigos de recuperação do MFA (cada pessoa gera novos) |
| `JWT_SECRET` + `ANON_KEY` + `SERVICE_ROLE_KEY` | sim, os três juntos (gere com `gen-env.sh` num arquivo temporário e copie as três linhas) | todo mundo precisa entrar de novo; tokens `tok_…` da API continuam valendo |
| `POSTGRES_PASSWORD`   | com cuidado                        | precisa trocar no banco também (`alter role … password`) para `postgres`, `supabase_admin`, `supabase_auth_admin`, `supabase_storage_admin`, `authenticator` |
| `DATA_ENCRYPTION_KEY` | **não**                            | sem recifrar, perde os CPFs, os segredos de webhook e as chaves de IA |

Chave de IA de uma empresa (de qualquer provedor: Anthropic, OpenAI, Gemini, personalizado…) não está no `.env`: o administrador da empresa
troca na tela de configurações da IA.

## 8. Dia a dia

```bash
vzn ps                       # estado dos serviços (web e worker devem estar "healthy")
vzn logs -f --tail 100 web   # logs do app
vzn logs -f --tail 100 worker
vzn restart worker           # reinicia só o worker
df -h /                      # disco (mídia e backups crescem)
du -sh /opt/vendzen/backups
```

- O worker grava um sinal de vida a cada volta; se travar, o Docker marca `unhealthy`.
- Mídia do WhatsApp é limpa pelo job `media.cleanup`; exportações LGPD somem em 7 dias
  (`lgpd.cleanup`); traces da IA em 90 dias.
- Atualizações do Ubuntu: `apt upgrade` de vez em quando e `reboot` se pedir (os serviços voltam
  sozinhos, `restart: unless-stopped`).

### Outro site na mesma VPS (ADR 0042)

O Caddy do Vendzen também atende domínios de outro projeto que more na mesma VPS: o projeto grava
`/opt/vendzen/caddy-sites/<nome>.caddy` e liga o Caddy dele na rede `vendzen_edge`. Para ver ou tirar:

```bash
ls /opt/vendzen/caddy-sites                 # sites extras atendidos
rm /opt/vendzen/caddy-sites/<nome>.caddy && vzn restart caddy   # deixa de atender aquele domínio
```

Se o Caddy não subir depois de mexer nessa pasta, o erro aparece em `vzn logs --tail 50 caddy`; tirar o
arquivo e `vzn restart caddy` volta o Vendzen. Restaurar um backup do Vendzen também tira o site extra do
ar enquanto roda.

## 9. Solicitações LGPD

Em **Configurações → LGPD (titulares)** o gerente registra o pedido do titular (exportar, apagar,
corrigir), aprova ou recusa. Exportar gera um ZIP (dados + mídias) que fica 7 dias para baixar;
apagar remove mensagens, mídias, notas, anexos e identificadores do contato e deixa um recibo. O
`audit_log` fica intacto (obrigação legal), mas sem o conteúdo apagado. Prazo legal: 15 dias.
Detalhes em [ADR 0024](adr/0024-lgpd-titulares.md).

## 10. Google Agenda e Meet (agenda)

A agenda (menu **Agenda**) funciona sem Google: as reuniões ficam no Vendzen e o local vem do tipo
de reunião (telefone, endereço ou link). Para cada pessoa poder conectar o Google Agenda, com o
"ocupado" dela e o link do Meet criado sozinho, a instalação precisa de um app OAuth do Google,
criado uma vez. Detalhes em [ADR 0032](adr/0032-agenda-propria.md) e [ADR 0039](adr/0039-google-pela-tela.md).

**Pela tela (sem terminal):** entre como platform admin em **Admin → Integrações** (ou clique em
**Configurar o Google** no aviso da Agenda → Google Agenda). A tela mostra os passos abaixo com os
links certos, o endereço de volta com botão Copiar e o formulário. **Salvar e testar** confere com o
Google antes de gravar; vale na hora, sem reiniciar. O segredo fica cifrado no banco.

1. Em [console.cloud.google.com](https://console.cloud.google.com), crie um projeto (ex.: "Vendzen").
2. **APIs e serviços → Biblioteca**: ative a **Google Calendar API**.
3. **Tela de consentimento OAuth** (ou "Google Auth Platform"):
   - tipo **Externo**; nome do app, e-mail de suporte e o domínio do Vendzen;
   - escopos: `openid`, `email`, `.../auth/calendar.events` e `.../auth/calendar.freebusy`;
   - **Publicar o app** ("Em produção"). Em "Teste" o Google derruba a conexão a cada 7 dias. Sem a
     verificação do Google, quem conecta vê um aviso de "app não verificado" (Avançado → continuar);
     o limite é de 100 contas, o que basta para uma instalação própria.
4. **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**, com o URI
   de redirecionamento autorizado:

   ```
   https://SEU-DOMINIO/api/agenda/google/callback
   ```

5. Cole o ID do cliente e a chave secreta em **Admin → Integrações → Salvar e testar**.

   Alternativa pelo terminal (vale se não houver nada salvo pela tela; com os dois, vale o da tela):

   ```bash
   bash infra/set-env.sh GOOGLE_CLIENT_ID 1234-abc.apps.googleusercontent.com
   bash infra/set-env.sh --secret GOOGLE_CLIENT_SECRET
   ```

6. Cada pessoa entra em **Agenda → Google Agenda → Conectar o Google** e autoriza com a conta dela.

Se a conexão aparecer como "erro" (senha trocada, acesso removido na conta Google), a pessoa clica em
**Conectar de novo**. As reuniões continuam valendo; só não criam evento no Google enquanto isso.
Trocar a `DATA_ENCRYPTION_KEY` derruba todas as conexões e os links de remarcar já enviados, e a
chave secreta salva pela tela precisa ser colada de novo. Trocar o app OAuth por outro (outro ID do
cliente) faz cada pessoa conectar de novo.
