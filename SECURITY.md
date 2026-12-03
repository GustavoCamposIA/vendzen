# Segurança

O Vendzen guarda conversas de WhatsApp, dados pessoais (inclusive CPF) e chaves de IA de empresas.
Falhas de segurança são levadas a sério.

## Como reportar

**Não abra uma issue pública.** Use o reporte privado do GitHub: aba **Security** do repositório →
**Report a vulnerability**. Inclua:

- o que você encontrou e o impacto (que dado vaza ou que ação um atacante consegue);
- como reproduzir (passos, requisição, versão/commit);
- se você já viu isso sendo explorado.

Você recebe uma resposta em até 7 dias. Pedimos que espere a correção ser publicada antes de divulgar.

## O que conta

Principalmente:

- uma empresa vendo ou alterando dados de outra (isolamento entre tenants, RLS);
- alguém com um papel menor fazendo o que só um papel maior pode (RBAC);
- leitura de segredos cifrados (`*_enc`), de tokens ou de chaves de IA;
- falsificação de webhook (WAHA, captação) ou SSRF pelo worker;
- falhas nos scripts de instalação, atualização e backup que exponham o `.env` ou os backups.

Problemas de uma instalação específica (VPS mal configurada, senha fraca) não são falhas do projeto,
mas sugestões para o instalador evitar o problema são bem-vindas.

## Versões

Só o `main` recebe correções. Para atualizar uma instalação: `bash /opt/vendzen/app/infra/update.sh`
(ou peça ao Claude na VPS: "atualizar o Vendzen").
