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
  áudio, imagem e PDF, e respeita um orçamento mensal. A chave da IA é da própria empresa: Anthropic,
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

**1.** Entre na VPS pelo terminal (no Windows, PowerShell; no Mac, Terminal):

```bash
ssh root@IP-DA-SUA-VPS
```

**2.** Cole este comando. Ele baixa o Vendzen e instala o Claude Code:

```bash
curl -fsSL https://raw.githubusercontent.com/GustavoCamposIA/vendzen/main/infra/bootstrap.sh | sudo bash
```

**3.** Abra o Claude e peça ajuda:

```bash
cd /opt/vendzen/app && ~/.local/bin/claude
```

Escreva: **quero instalar o Vendzen**. O Claude confere a VPS e pergunta uma coisa de cada vez. Ele
explica como apontar o domínio e configurar o e-mail, instala, resolve os problemas comuns e te
acompanha até o primeiro acesso, o WhatsApp conectado e o primeiro backup. Cada comando que ele for
rodar aparece para você aprovar antes.

Senhas e chaves **nunca** passam pelo chat do Claude: a senha do e-mail você digita numa janela
separada, e a chave da IA, direto na tela do Vendzen.

Depois, para atualizar, fazer backup ou resolver um problema, abra o Claude na mesma pasta e peça
("atualizar o Vendzen", "o Vendzen caiu").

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
