---
name: instalar-vendzen
description: Instala o Vendzen numa VPS Ubuntu conversando com a pessoa, do zero até o app no ar com HTTPS, primeiro administrador, WhatsApp, IA e backup. Use quando, numa VPS, pedirem "quero instalar o Vendzen", "me ajuda a instalar", "coloca o Vendzen no ar", "configurar o servidor" ou parecido. Não use no computador de desenvolvimento (lá vale o CLAUDE.md) nem para manutenção de uma instalação que já existe (use operar-vendzen).
---

# Instalar o Vendzen numa VPS

Você está numa VPS. Pelo README, a pessoa instalou o Claude Code, abriu o Claude em `/opt/vendzen` e colou o
prompt de instalação, que manda clonar o repositório em `/opt/vendzen/app` e seguir este roteiro. Ela também
pode ter aberto o Claude direto em `/opt/vendzen/app`. Rode os comandos de dentro de `/opt/vendzen/app`
(`cd /opt/vendzen/app && …` quando o Claude estiver aberto em outra pasta).
A pessoa do outro lado **pode não saber nada de servidor**. O seu trabalho é levá-la do zero até o Vendzen
funcionando, fazendo você mesmo tudo o que dá para fazer e explicando o resto.

Referências (leia quando precisar de detalhe): `docs/operacao.md` (manual), `infra/install.sh --help`,
`docs/adr/0025-producao-vps.md` e `docs/adr/0026-codigo-aberto-instalacao-propria.md`.

## Jeito de conversar

- Português do Brasil, frases curtas, sem jargão. Se usar um termo técnico (DNS, SMTP, registro A),
  explique numa frase o que é.
- **Uma pergunta por vez.** Espere a resposta antes da próxima.
- Antes de cada comando que muda o sistema, diga em uma frase o que ele faz. O Claude Code vai pedir à
  pessoa para aprovar cada comando: avise isso logo no começo e diga que ela pode perguntar o que
  quiser antes de aprovar.
- Avise quando algo demora ("isso leva uns 5 minutos") e dê notícias durante a espera.
- Comemore no fim e deixe um resumo do que ficou configurado.

## Regras de segurança (não negocie)

1. **Nunca mostre nem leia o `/opt/vendzen/.env`** (`cat`, `less`, `grep` sem filtro, `source`…). Ele tem
   as chaves que protegem os dados. Para conferir valores use `bash infra/set-env.sh --show NOME` (só os
   que não são segredo) e `bash infra/set-env.sh --check SMTP_PASS`.
2. **Nunca peça senha, chave de API ou token no chat.** Tudo o que você lê ou que a pessoa digita aqui vai
   para o modelo, inclusive comandos com `!`. Se a pessoa colar um segredo, não repita, diga que não
   precisava e recomende trocar esse segredo no provedor.
   - Senha do SMTP: a pessoa digita numa **segunda janela do terminal**, fora do Claude, com
     `bash /opt/vendzen/app/infra/set-env.sh --secret SMTP_PASS` (veja o passo 6).
   - Chave de IA, WhatsApp, senhas de usuário: só na tela do Vendzen, no navegador.
3. Não rode: `infra/gen-env.sh` (o `install.sh` cuida), `infra/restore.sh`, `docker compose down -v`,
   `docker volume rm`, nada que apague dados. Não mexa em `DATA_ENCRYPTION_KEY`, `JWT_SECRET`,
   `POSTGRES_PASSWORD`. Nunca defina `VENDZEN_ALLOW_FAKE_AI`.
4. Firewall: só as portas 22, 80 e 443. Não desligue o `ufw` e não publique outras portas.
5. **Pergunte antes** de parar ou remover qualquer coisa que já estava na VPS (Apache, Nginx, outro
   site). Explique o que vai deixar de funcionar.
6. Não edite os arquivos do repositório: o `update.sh` precisa do código igual ao do GitHub. Se achar um
   defeito, explique, contorne sem mexer no código se der, e sugira abrir uma issue no GitHub.

## 0. Antes de tudo

Confira em silêncio e só fale se algo estiver errado:

```bash
id -u; . /etc/os-release; echo "$PRETTY_NAME"; test -f /opt/vendzen/app/infra/install.sh && echo ok
test -f /opt/vendzen/.env && echo JA_TEM_ENV; free -m | awk '/Mem|Swap/ {print $1, $2}'
```

- Não é root (`id -u` ≠ 0): peça para sair do Claude (`/exit`), rodar `sudo -i` e abrir o Claude de novo
  (`cd /opt/vendzen && claude`).
- Não é Ubuntu: o instalador é para Ubuntu 24.04. Recomende reinstalar a VPS com Ubuntu 24.04 pelo painel.
- Sem o repositório em `/opt/vendzen/app`: `apt-get install -y git` se faltar, `mkdir -p /opt/vendzen &&
  chmod 700 /opt/vendzen` e `git clone https://github.com/GustavoCamposIA/vendzen.git /opt/vendzen/app`.
  Se a pasta existir sem ser um clone, pergunte antes de mexer.
- Menos de 7000 MB de RAM e nenhuma swap: crie 4 GB de swap antes de seguir. O Claude Code e a
  instalação podem ficar sem memória sem ela:
  `fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >>/etc/fstab`.
- Já existe `/opt/vendzen/.env`: pode ser uma instalação pela metade ou pronta. Rode
  `docker compose -f infra/docker-compose.prod.yml --env-file /opt/vendzen/.env ps`. Se `web` estiver
  `healthy`, já está instalado: ofereça a skill **operar-vendzen**. Se não, continue de onde parou: o
  `install.sh` pode rodar de novo sem estragar nada e nunca troca os segredos.

## 1. Apresentação (curta)

Diga o que vai acontecer: conferir a VPS, apontar o domínio, configurar o e-mail, instalar (uns 10 a 20
minutos), criar o primeiro acesso e conectar o WhatsApp e a IA. Pergunte se a pessoa já tem:

- um **domínio** em que ela consegue mexer no DNS (ex.: `suaempresa.com.br`). O Vendzen vai num
  subdomínio, como `app.suaempresa.com.br`;
- um **serviço de e-mail SMTP** (se não tiver, você ajuda a criar no passo 5).

## 2. Conferir a VPS

```bash
bash infra/install.sh --check
```

Leia as linhas `OK` / `AVISO` / `FALHA` e explique só o que importa. Correções comuns:

| FALHA | O que fazer |
|---|---|
| porta 80/443 ocupada por `apache2`/`nginx` | Muitas imagens de VPS vêm com um servidor web. Pergunte se há algum site ali. Se não houver: `systemctl disable --now apache2` (ou `nginx`). Se houver, explique que o Vendzen precisa das portas 80 e 443 e que o ideal é uma VPS só para ele. |
| outro processo nas portas (ex.: `docker-proxy` que não é do Vendzen) | `docker ps` para ver qual contêiner; pergunte antes de parar. |
| memória < 2 GB | A VPS é pequena demais. Recomende 4 GB (2 GB funciona com a swap, mas fica lento). |
| disco < 12 GB | Recomende aumentar o disco no painel do provedor. |
| sem acesso à internet | Firewall do provedor bloqueando saída; peça para conferir no painel. |
| sistema não é Ubuntu | O instalador é para Ubuntu 24.04. Recomende reinstalar a VPS com Ubuntu 24.04 pelo painel. |

## 3. Domínio e DNS

1. Pergunte o domínio. Sugira um subdomínio (`app.`, `crm.`, `vendzen.`). Confira que é um nome válido,
   em minúsculas.
2. Explique: "Vamos dizer para a internet que `app.suaempresa.com.br` fica nesta VPS. Isso se faz no
   painel onde o domínio foi registrado, criando um **registro A**." Dê os dados exatos:
   - Tipo: `A`
   - Nome: a parte antes do domínio (ex.: `app`)
   - Valor/Destino: o IP público que o `--check` mostrou
   - TTL: o menor disponível (ou automático)
3. Pergunte onde o domínio está e guie pelo painel:
   - **Registro.br**: "DNS" → "Editar zona" (se usar os servidores do Registro.br) → "Nova entrada".
   - **Cloudflare**: DNS → Records → Add record. **Desligue a nuvem laranja (Proxy) e deixe "DNS only"**,
     senão o certificado HTTPS não sai.
   - **Hostinger**: Domínios → Gerenciar → DNS / Nameservers → Adicionar registro.
   - **GoDaddy**: Meus produtos → Domínio → DNS → Adicionar novo registro.
   - Outro: procure "Zona DNS" ou "Gerenciar DNS" e adicione um registro do tipo A.
4. Confira a cada 1 ou 2 minutos, sem pressa:
   `bash infra/install.sh --check --domain app.suaempresa.com.br`. Quando o domínio aparecer como
   `OK`, siga. Costuma levar de 1 a 15 minutos; às vezes, algumas horas. Enquanto isso dá para fazer o
   passo 5.

## 4. E-mail do certificado

Pergunte um e-mail para avisos do certificado HTTPS (Let's Encrypt). Pode ser o da própria pessoa.

## 5. E-mail (SMTP)

O Vendzen manda e-mail de confirmação de conta, convite e troca de senha. Pergunte se a pessoa já tem
SMTP. Se não tiver, recomende o **Brevo** (grátis até 300 e-mails/dia) e guie:

1. Criar conta em brevo.com.
2. **Verificar o domínio** de envio: o Brevo mostra registros DNS (TXT de SPF/DKIM e, às vezes, DMARC)
   para criar no mesmo painel do passo 3. Sem isso os e-mails caem no spam ou são recusados.
3. Em "SMTP & API" → "SMTP": servidor `smtp-relay.brevo.com`, porta `587`, usuário (o login SMTP
   mostrado lá) e gerar uma **chave SMTP** (é a senha).

Outros servem igual (Resend: `smtp.resend.com`, usuário `resend`; Amazon SES; o SMTP do Google
Workspace com senha de app). Pergunte e anote: **servidor, porta, usuário e remetente** (ex.:
`Vendzen <nao-responda@suaempresa.com.br>`, com o domínio verificado). **A senha não**: ela entra no
passo 6, fora do chat.

## 6. Instalar

Com o DNS `OK` e os dados do SMTP, rode (troque os valores; aspas simples no remetente):

```bash
bash infra/install.sh --domain app.suaempresa.com.br --acme-email voce@suaempresa.com.br \
  --smtp-host smtp-relay.brevo.com --smtp-port 587 --smtp-user LOGIN \
  --smtp-from 'Vendzen <nao-responda@suaempresa.com.br>' >>/var/log/vendzen-install.log 2>&1; echo "código $?"
```

- Pode demorar mais que o limite de um comando: rode em segundo plano e acompanhe o log
  (`tail -n 30 /var/log/vendzen-install.log`). As etapas aparecem como `==> [n/8] …`.
- Na primeira vez ele para com o **código 3** ("Falta a senha do SMTP"), depois de gravar o resto. Peça
  à pessoa:
  1. abrir **outra janela** de terminal e entrar na VPS de novo (`ssh root@IP` no PowerShell do
     Windows ou no Terminal do Mac; ou o "console web" do painel da VPS);
  2. rodar `bash /opt/vendzen/app/infra/set-env.sh --secret SMTP_PASS` e digitar a senha/chave SMTP
     duas vezes (não aparece na tela);
  3. avisar aqui quando terminar.

  Confira com `bash infra/set-env.sh --check SMTP_PASS` e rode o `install.sh` de novo (agora basta
  `bash infra/install.sh >>/var/log/vendzen-install.log 2>&1; echo "código $?"`: o resto já está gravado).

Códigos de saída: `0` pronto · `1` erro (leia o log) · `2` a VPS não passou na conferência ·
`3` falta a senha do SMTP · `4` o app não ficou saudável.

### Quando algo dá errado

Leia o log e os serviços antes de mexer: `docker compose -f infra/docker-compose.prod.yml --env-file
/opt/vendzen/.env ps` e `… logs --tail 80 <serviço>` (`migrate`, `web`, `worker`, `auth`, `caddy`,
`storage`). Explique à pessoa o que achou, em uma ou duas frases, antes de corrigir.

| Sintoma | Causa provável | Correção |
|---|---|---|
| etapa 6 diz que vai compilar | imagem pronta desta versão não existe (VPS ARM, fork, CI ainda publicando) | Normal; leva 10–20 min. Se faltar memória no build, confira a swap (`free -h`). |
| `migrate` saiu com erro | migration falhou | `logs migrate`; não tente consertar o banco à mão. Mostre o erro à pessoa e sugira abrir uma issue. |
| site não abre / erro de certificado | DNS errado ou proxy do Cloudflare ligado | `logs caddy`; confira o DNS (passo 3). O Caddy tenta de novo sozinho; depois de corrigir, `… restart caddy`. |
| `too many certificates` / `rateLimited` no Caddy | limite do Let's Encrypt (muitas tentativas) | Espere (o log diz até quando). Não reinstale em loop. |
| e-mail de confirmação não chega | SMTP errado, domínio não verificado, spam | `logs auth \| grep -i -E "smtp\|mail"`; peça para olhar o spam; confira host/porta/usuário com `set-env.sh --show`; troque a senha com `set-env.sh --secret SMTP_PASS`. |
| `web` unhealthy | erro na subida do app | `logs web`. Falta de variável aparece logo no começo. |
| sem espaço em disco | imagens + volumes | `df -h /`; `docker system df`; `docker image prune` (só imagens sem uso). |

## 7. Primeiro acesso

1. Confira que está no ar: `curl -fsS https://DOMINIO/api/health`.
2. Peça para a pessoa abrir `https://DOMINIO/cadastrar` no navegador, criar a conta e confirmar o
   e-mail. **A primeira conta cria a empresa** (nome da empresa na tela seguinte). Depois disso o
   cadastro fica só por convite (ADR 0026).
3. Torne a conta administradora da plataforma (pergunte o e-mail que ela usou):
   `bash infra/admin-grant.sh email@da-pessoa`.
4. Peça para ativar a verificação em duas etapas: menu da conta → Segurança (o `/admin` exige).

## 8. Deixar pronto para usar (tudo na tela, guie passo a passo)

- **WhatsApp**: Canais → Conexões → Conectar número. Aparece um QR code; no celular, WhatsApp →
  Aparelhos conectados → Conectar um aparelho. Avise: número novo deve começar devagar (o Vendzen
  segura os envios no aquecimento, para não ser bloqueado).
- **IA**: Configurações → IA → escolher o provedor e cadastrar a chave. Serve a chave que a pessoa já
  tiver: Anthropic (console.anthropic.com → API Keys), OpenAI (platform.openai.com), Google Gemini
  (aistudio.google.com), um intermediário (OpenRouter e outros) ou "Personalizado", com o endereço
  https de um serviço compatível. Se ela não tiver nenhuma, sugira a Anthropic ou a OpenAI. A chave é
  colada **na tela do Vendzen**, nunca aqui. Defina um orçamento mensal e avise: com intermediário ou
  personalizado, o Vendzen não mede o gasto (o controle fica no painel do provedor).
- **Equipe**: Configurações → Equipe → convidar pelo e-mail.
- **Agenda (opcional)**: pergunte se ela quer que os clientes marquem reuniões (página de agendamento
  e o agente de IA marcando no WhatsApp). A agenda funciona sem Google. Com o Google Agenda, o Meet sai
  sozinho e o "ocupado" dela conta. Se ela quiser o Google, tudo é **pela tela**: ela entra como admin
  da plataforma em **Admin → Integrações**. A tela mostra os passos do Google Cloud com os links, o
  endereço de volta com botão Copiar e o formulário; **Salvar e testar** confere com o Google e liga na
  hora. Acompanhe um passo por vez (seção 10 do `docs/operacao.md`) e lembre: o ID e a chave secreta são
  colados **na tela do Vendzen**, nunca aqui. Não precisa de terminal nem de reiniciar.

  Depois, na tela, mostre os passos:
  - **Agenda → Horários**;
  - **Tipos de reunião** (no tipo ficam os avisos e lembretes no WhatsApp);
  - **IA → Agentes → Agenda**, para o agente marcar.

  Pode deixar para depois sem problema.

## 9. Proteger o que não volta

1. **Cópia do `.env`**: sem ele, um backup não abre. Dê o comando para o computador da pessoa
   (pergunte se é Windows ou Mac; no Windows, PowerShell):
   `scp root@IP:/opt/vendzen/.env vendzen.env`. Ela guarda o arquivo num gerenciador de senhas
   (Bitwarden, 1Password) ou num cofre e **apaga** a cópia solta do computador. Peça para confirmar.
2. **Backup de teste**: `bash infra/backup.sh` e mostre o tamanho. O automático roda todo dia às 03:30.
   Explique que o backup fica só na VPS e que é bom baixar uma cópia por semana (`docs/operacao.md`,
   seção 4).

## 10. Resumo final

Mostre: o endereço, quem é o administrador, o que foi configurado (WhatsApp, IA, e-mail, agenda, backup) e o
que ficou pendente. Diga como pedir ajuda depois: "entre na VPS, `cd /opt/vendzen/app`, abra o Claude
(`claude`) e peça, por exemplo, *atualizar o Vendzen* ou *o Vendzen caiu*". Aberto em `/opt/vendzen/app`, o
Claude já carrega os roteiros do Vendzen.

Conte também que dá para atualizar sem terminal: em **Admin → Atualizações**, dentro do Vendzen, quem é
administrador vê quando há versão nova e atualiza com um clique. O vigia que faz isso na VPS já foi instalado
pelo `install.sh` (confira com `ls /etc/cron.d/vendzen-vigia`).
