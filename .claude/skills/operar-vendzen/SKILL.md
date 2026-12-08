---
name: operar-vendzen
description: Cuida de um Vendzen já instalado numa VPS — ver se está tudo no ar, atualizar para a versão nova, fazer, baixar e restaurar backup, ler logs, trocar o e-mail (SMTP) ou o domínio, resolver "o Vendzen caiu", disco cheio, certificado HTTPS, WhatsApp desconectado e o vigia das atualizações pela tela (Admin → Atualizações). Use quando, numa VPS com o Vendzen, pedirem "atualizar o Vendzen", "o app caiu", "fazer backup", "restaurar", "trocar o SMTP", "ver os logs", "a atualização pela tela falhou" ou parecido. Para instalar do zero use instalar-vendzen; no computador de desenvolvimento vale o CLAUDE.md.
---

# Operar o Vendzen numa VPS

Você está em `/opt/vendzen/app`, numa VPS onde o Vendzen já foi instalado (`/opt/vendzen/.env` existe).
O manual completo é `docs/operacao.md`; esta skill é o roteiro para conversar com quem cuida do
servidor, que pode não ser técnico.

**As regras de segurança da skill `instalar-vendzen` valem aqui igual.** Leia a seção "Regras de
segurança" de `.claude/skills/instalar-vendzen/SKILL.md` antes de agir. Resumo: nunca leia nem mostre o
`.env`; nunca peça segredo no chat (senha do SMTP só por `set-env.sh --secret` numa outra janela);
nada que apague dados sem a pessoa entender e confirmar; não edite o código.

Atalho para os comandos abaixo:

```bash
vzn() { docker compose -f /opt/vendzen/app/infra/docker-compose.prod.yml --env-file /opt/vendzen/.env "$@"; }
```

(Defina a função no mesmo comando em que for usar: o shell não guarda de um comando para outro.)

## Primeiro: como está?

```bash
vzn ps; df -h /; free -h; curl -fsS -o /dev/null -w '%{http_code}\n' https://$(bash infra/set-env.sh --show VENDZEN_DOMAIN)/api/health
```

`web` e `worker` devem estar `healthy`, `migrate` `exited (0)`. Explique em uma frase o estado geral
antes de mexer em qualquer coisa.

## Atualizar

1. `bash infra/update.sh --check` mostra se há versão nova e o que mudou (lista de commits). Resuma as
   mudanças em linguagem simples.
2. Com o ok da pessoa: `bash infra/update.sh >>/var/log/vendzen-update.log 2>&1; echo "código $?"`
   (em segundo plano se demorar; acompanhe com `tail`). Ele faz backup antes, baixa as imagens da
   versão (ou compila, se não houver), aplica as migrations e, se o app novo não subir, **volta sozinho**
   para a versão anterior.
3. Código ≠ 0: mostre o fim do log e explique. Não tente "forçar". Sugira abrir uma issue no GitHub
   com o trecho do log (sem dados de clientes).
4. Depois de atualizar, confira se o **vigia das atualizações** está instalado:
   `ls /etc/cron.d/vendzen-vigia`. Se não estiver, rode `bash infra/vigia.sh --install`. VPS
   instalada antes da Fase 9 não tem o vigia. Com ele, a pessoa atualiza sozinha em
   **Admin → Atualizações**, dentro do Vendzen. Conte isso a ela.

Pela tela, o vigia (cron, a cada minuto) roda o mesmo `update.sh`. Para ver o que aconteceu:
- `bash infra/vigia.sh --status`;
- `tail -n 50 /var/log/vendzen-vigia.log`;
- o registro mais novo em `/var/log/vendzen-update-*.log`.

## Backup

- Fazer agora: `bash infra/backup.sh`. Listar: `ls -1 /opt/vendzen/backups/daily /opt/vendzen/backups/weekly /opt/vendzen/backups/kept`.
- O automático roda às 03:30; log em `/var/log/vendzen-backup.log`.
- **Disco cheio ou "quero liberar espaço"**: a pessoa faz sozinha em **Admin → Backups**, dentro do
  Vendzen. Lá ela vê o espaço, marca os backups e apaga. Também pode **Guardar** um backup, que sai da
  rotação (`kept`) e fica até ela apagar. Conte isso a ela antes de apagar qualquer coisa pelo terminal.
  O mais novo nunca sai. Diário e semanal do mesmo domingo são a mesma cópia: apagar só um não libera
  espaço. Quem faz o pedido é o vigia (`bash infra/vigia.sh --status` mostra os últimos).
- **Baixar para o computador** (o backup só existe na VPS): dê o comando para o sistema da pessoa,
  com o nome da pasta mais recente:
  `scp -r root@IP:/opt/vendzen/backups/daily/vendzen-AAAAMMDD-HHMMSS .`
  Lembre que tem dados pessoais de clientes: guardar em disco cifrado ou cofre.

## Restaurar (apaga os dados atuais)

Só com pedido claro da pessoa. Antes de rodar, explique em palavras simples:

- tudo o que entrou depois do backup some do Vendzen (mensagens ficam só no celular);
- o script faz um backup do estado atual antes, então dá para voltar;
- apagamentos LGPD feitos depois do backup são refeitos sozinhos.

Pergunte qual backup (mostre a lista com datas). O script pede para digitar `RESTAURAR`: **a pessoa
digita** numa janela dela (`bash /opt/vendzen/app/infra/restore.sh <pasta>`). Não use
`VENDZEN_RESTORE_YES`. Se o script recusar a chave (`DATA_ENCRYPTION_KEY` diferente), é porque o `.env`
atual não é o da época do backup: veja `docs/operacao.md`, seção 6.

## Trocar configurações

- E-mail (SMTP): `bash infra/set-env.sh SMTP_HOST …` / `SMTP_PORT` / `SMTP_USER` / `SMTP_FROM`
  (valores sem segredo, pode rodar você). A senha: a pessoa roda
  `bash /opt/vendzen/app/infra/set-env.sh --secret SMTP_PASS` numa outra janela. O script reinicia os
  serviços sozinho.
- Domínio novo: primeiro o registro A do domínio novo (como no passo 3 da instalação), depois
  `bash infra/set-env.sh VENDZEN_DOMAIN novo.dominio.com.br`. Avise que todo mundo vai precisar entrar
  de novo e que links antigos de convite deixam de funcionar.
- Google Agenda e Meet (menu Agenda): sem isso a agenda funciona, só sem Meet e sem o "ocupado" do Google.
  É **pela tela**: a pessoa entra como admin da plataforma em **Admin → Integrações** (ou clica em
  **Configurar o Google** no aviso da Agenda → Google Agenda), segue os passos com os links e cola o ID
  e a chave secreta lá; **Salvar e testar** liga na hora, sem reiniciar. Acompanhe pela seção 10 do
  `docs/operacao.md`, um passo por vez. Nunca peça o ID ou a chave no chat. Se o Google recusar, quase
  sempre o ID e a chave são de clientes diferentes, ou falta o endereço de volta no Google Cloud.
- Segredos gerados na instalação (`DATA_ENCRYPTION_KEY`, `JWT_SECRET`, `APP_SECRET`, `POSTGRES_PASSWORD`,
  `WAHA_API_KEY`): **não** troque por conta própria. Mostre a tabela da seção 7 do `docs/operacao.md` e
  deixe a pessoa decidir.

## Problemas comuns

| Sintoma | O que olhar | Correção |
|---|---|---|
| "o site não abre" | `vzn ps`; `vzn logs --tail 80 caddy web` | Serviço parado: `vzn up -d --no-build`. VPS reiniciou: os serviços voltam sozinhos em 1–2 min. |
| o Caddy não sobe depois de instalar outro site na VPS | `vzn logs --tail 50 caddy`; `ls /opt/vendzen/caddy-sites` | Arquivo `.caddy` do outro projeto com erro (ADR 0042): tire-o e `vzn restart caddy`; o Vendzen volta. Avise a pessoa que o outro site saiu do ar. |
| aviso de certificado | `vzn logs --tail 100 caddy` | DNS mudou ou proxy do Cloudflare ligado; o Caddy renova sozinho quando o DNS está certo. |
| `worker` unhealthy / mensagens não saem | `vzn logs --tail 100 worker` | `vzn restart worker`. Se repetir, mostre o erro. |
| WhatsApp desconectado | tela Canais → Conexões | Ler o QR de novo na tela. Se cair sempre, `vzn logs --tail 100 waha`. |
| e-mails não chegam | `vzn logs --tail 100 auth \| grep -i -E "smtp\|mail"` | Conferir SMTP (`set-env.sh --show SMTP_HOST` etc.), spam, domínio verificado no provedor. |
| disco cheio | `df -h /`; `docker system df`; `du -sh /opt/vendzen/backups/*` | `docker image prune -f` (imagens sem uso). Backups: só os 7+4 mais novos ficam; se ainda faltar, aumentar o disco. Nunca apague volumes. |
| lento / sem memória | `free -h`; `docker stats --no-stream` | Mais RAM na VPS; `WORKER_CONCURRENCY` menor (`set-env.sh WORKER_CONCURRENCY 2`). |
| Google Agenda "erro" / reunião sem Meet | tela Agenda → Google Agenda; `vzn logs --tail 100 worker \| grep -i google` | A pessoa clica em **Conectar de novo**. "redirect_uri_mismatch": o URI no Google Cloud tem de ser `https://DOMINIO/api/agenda/google/callback`. App em "Teste" cai a cada 7 dias: publicar. |
| "O Google recusou o ID ou a chave secreta" (Admin → Integrações) | o ID e a chave colados na tela | Copiar os dois do **mesmo** cliente OAuth (Google Cloud → Google Auth Platform → Clientes); a chave começa com `GOCSPX-`. "Não deu para ler a chave secreta salva": a `DATA_ENCRYPTION_KEY` mudou, colar de novo. |
| Admin → Atualizações diz "sem sinal do vigia" ou "vigia não instalado" | `ls /etc/cron.d/vendzen-vigia`; `systemctl status cron`; `tail -n 30 /var/log/vendzen-vigia.log` | `bash infra/vigia.sh --install`. Banco fora do ar também cala o vigia: veja `vzn ps`. |
| a atualização pela tela "voltou" ou "falhou" | `bash infra/vigia.sh --status`; o `/var/log/vendzen-update-*.log` mais novo | "Voltou": a versão nova não subiu e o sistema ficou na anterior. Explique o motivo do log. "Interrompida no meio": confira `git log -1 --oneline` e `vzn ps` antes de tentar de novo. |
| esqueceu a senha | — | "Esqueci a senha" na tela de entrar. Se for o único admin e o e-mail não chega, resolva o SMTP primeiro. |
| a IA não responde | tela Configurações → IA (status da chave) e o aviso no topo do app; `vzn logs --tail 100 worker \| grep -i -E "provedor\|ia"` | Chave "Recusada" ou sem crédito: a pessoa troca a chave ou põe crédito **na tela** (nunca peça a chave no chat). Personalizado com "endereço interno": só endereço https público é aceito. Modelo de outro provedor: criar versão nova do agente com um modelo da lista. |

Atualizações do Ubuntu: `apt update && apt upgrade -y` de vez em quando; se pedir, `reboot` (avise que
o Vendzen fica fora do ar por 1 ou 2 minutos).
