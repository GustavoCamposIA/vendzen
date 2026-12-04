# Vendzen

CRM de vendas com agentes de IA, nativo em WhatsApp. Pessoas e agentes de IA atendem, qualificam e
movem leads no funil lado a lado, com governança, auditoria e LGPD. Código aberto (MIT), para rodar
**na sua própria VPS**: os dados dos seus clientes ficam com você.

Feito para negócios brasileiros que vendem conversando: clínicas, imobiliárias, e-commerce,
infoprodutos, agências e serviços.

## O que ele faz

- **Atendimento no WhatsApp**: vários números pareados por QR code, inbox em tempo real com mídia,
  setores com rodízio, transferência com motivo, notas internas, respostas rápidas e proteção
  anti-bloqueio (limites, horário, aquecimento do número, descadastro por STOP).
- **Agente de IA que trabalha no CRM**: responde, qualifica, atualiza o contato, cria o lead e passa
  para uma pessoa quando precisa. Usa uma base de conhecimento (textos, arquivos, sites, FAQ), entende
  áudio, imagem e PDF, e respeita um orçamento mensal. Um **escritório em pixel art** mostra cada
  agente na sua sala, ao vivo: pensando, atendendo, livre ou parado, e por quê. A chave da IA é da própria empresa: Anthropic,
  OpenAI, Google Gemini, OpenRouter, DeepSeek, Groq, Mistral, xAI ou qualquer serviço compatível.
- **CRM**: contatos (CPF cifrado), empresas (enriquecidas pelo CNPJ), funis com o vocabulário do seu
  negócio, kanban, tarefas, importação de planilhas.
- **Automações** "quando / se / então" e **captação** de leads por formulário ou webhook.
- **Equipe e governança**: papéis (leitor, atendente, gerente, admin), carteira por atendente,
  verificação em duas etapas, auditoria de tudo, API REST com tokens.
- **LGPD**: pedidos do titular (exportar, apagar, corrigir) com aprovação e recibo.

## Instalar (com a ajuda do Claude)

Você precisa de:

| | |
|---|---|
| **VPS** | Ubuntu 24.04 limpa, 2 vCPU, 4 GB de RAM, 40 GB de disco (Hostinger, Contabo, DigitalOcean, Hetzner…) |
| **Domínio** | um domínio em que você consiga criar um registro de DNS (o Vendzen fica num subdomínio, como `app.suaempresa.com.br`) |
| **E-mail SMTP** | para os e-mails de login e convite (Brevo tem plano grátis) |
| **Claude** | uma conta paga do Claude (Pro ou superior) ou uma chave da Anthropic Console, para o assistente que guia a instalação. O plano grátis não inclui o Claude Code |

São quatro passos. Você só cola comandos; o Claude faz o resto conversando com você.

### 1. Entre na VPS

No seu computador, abra o terminal (Windows: **PowerShell**; Mac: **Terminal**) e conecte na VPS com o
IP e a senha que o provedor te mandou:

```bash
ssh root@IP-DA-SUA-VPS
```

Na primeira vez ele pergunta se confia no servidor: escreva `yes` e aperte Enter. A senha não aparece
enquanto você digita; é normal.

> Se o provedor te deu um usuário que não é `root` (por exemplo, `ubuntu`), entre com ele e rode
> `sudo -i` antes de seguir.

### 2. Instale o Claude Code

Cole este comando. É o instalador oficial da Anthropic e instala só o Claude Code (o Vendzen vem
depois, pelas mãos do próprio Claude):

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

Depois, cole este para o terminal achar o comando `claude`:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
```

### 3. Abra o Claude e faça o login

Crie a pasta onde o Vendzen vai morar e abra o Claude dentro dela:

```bash
mkdir -p /opt/vendzen && chmod 700 /opt/vendzen && cd /opt/vendzen && claude
```

Na primeira vez:

1. Ele pergunta o tema de cores: escolha qualquer um e aperte Enter.
2. Escolha entrar com a sua conta do Claude. Ele mostra um **link**: copie, abra no navegador do seu
   computador e autorize. Se aparecer um **código**, copie e cole no terminal.
3. Ele pergunta se você confia nesta pasta: confirme.

### 4. Cole o prompt de instalação

Copie o texto abaixo inteiro e cole no Claude:

```text
Quero instalar o Vendzen nesta VPS. O Vendzen é um CRM de código aberto, e o repositório oficial é
https://github.com/GustavoCamposIA/vendzen

Faça nesta ordem:

1. Confira que estamos como root numa VPS Ubuntu (de preferência 24.04). Se não estivermos como
   root, pare e me explique como entrar como root.
2. Instale o git, se faltar, e baixe o repositório oficial em /opt/vendzen/app:
   git clone https://github.com/GustavoCamposIA/vendzen.git /opt/vendzen/app
   Se essa pasta já existir, não apague nada: só atualize com
   git -C /opt/vendzen/app pull --ff-only
3. Leia inteiro o roteiro de instalação que vem no repositório,
   /opt/vendzen/app/.claude/skills/instalar-vendzen/SKILL.md, e siga esse roteiro do começo ao
   fim, rodando os comandos de dentro de /opt/vendzen/app. Ele é o jeito certo de instalar: tem a
   ordem dos passos, as regras de segurança e a solução dos erros mais comuns.

Como quero que você conduza:
- Fale comigo em português simples: eu posso não entender nada de servidor. Quando usar um termo
  técnico, explique numa frase.
- Faça uma pergunta por vez e espere a minha resposta.
- Antes de cada comando que muda alguma coisa na VPS, diga em uma frase o que ele faz.
- Nunca me peça senha, chave de API ou token aqui no chat, e nunca abra o arquivo /opt/vendzen/.env.
  A senha do e-mail eu digito numa outra janela do terminal, e a chave da IA, na tela do Vendzen.
- Não pare nem apague nada que já existia na VPS sem me perguntar antes.
- Não altere os arquivos do repositório.

Vá até o fim: o Vendzen no ar com HTTPS no meu domínio, a minha conta de administrador criada, o
WhatsApp e a IA conectados e o primeiro backup feito.
```

O Claude confere a VPS e pergunta uma coisa de cada vez. Ele explica como apontar o domínio e
configurar o e-mail, instala (uns 10 a 20 minutos), resolve os problemas comuns e te acompanha até o
primeiro acesso. **Cada comando que ele for rodar aparece para você aprovar antes**: se tiver dúvida,
pergunte o que o comando faz antes de aprovar.

Senhas e chaves **nunca** passam pelo chat do Claude: a senha do e-mail você digita numa janela
separada, e a chave da IA, direto na tela do Vendzen.

Depois, para atualizar, fazer backup ou resolver um problema, entre na VPS, abra o Claude na pasta do
Vendzen e peça (por exemplo, "atualizar o Vendzen" ou "o Vendzen caiu"):

```bash
cd /opt/vendzen/app && claude
```

<details>
<summary>Prefere instalar sem o Claude?</summary>

```bash
git clone https://github.com/GustavoCamposIA/vendzen.git /opt/vendzen/app
bash /opt/vendzen/app/infra/install.sh
```

O instalador pergunta o domínio, o e-mail do certificado e o SMTP. O passo a passo, backup,
atualização e recuperação estão no [manual de operação](docs/operacao.md).
</details>

## Custos de quem instala

- A VPS (o preço de uma de 4 GB varia por provedor).
- A IA é cobrada pelo provedor direto da sua chave, pelo uso. O Vendzen mostra o gasto e respeita o
  orçamento que você definir.
- O WhatsApp usa o seu número pelo WAHA (gratuito), pareado por QR code.

## Estado

MVP completo (fases 1 a 5), ainda jovem: faça backup e teste antes de colocar a operação inteira
em cima. O histórico de decisões está em [docs/adr](docs/adr/), e o que cada fase
entregou, em [docs/fases](docs/fases/).

## Para quem desenvolve

- [Rodar localmente e testar](docs/desenvolvimento.md)
- [Convenções do projeto (humanos e agentes)](CLAUDE.md)
- [Como contribuir](CONTRIBUTING.md) · [Reportar uma falha de segurança](SECURITY.md)
- [Especificação](docs/00-especificacao.md) · [Plano técnico](docs/01-plano.md)

## Licença

[MIT](LICENSE).
