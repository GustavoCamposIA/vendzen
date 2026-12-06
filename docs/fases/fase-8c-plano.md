# Fase 8c — Conectar o Google pela tela (plano)

Status: **aprovado** pelo dono em 2026-12-05, com as duas recomendações. Base: [ADR 0032](../adr/0032-agenda-propria.md).
Decisão: [ADR 0039](../adr/0039-google-pela-tela.md). Roteiro: [fase-8c-verificacao.md](fase-8c-verificacao.md).

## O problema
Hoje o Meet e a leitura do Google Agenda só funcionam depois de alguém gravar `GOOGLE_CLIENT_ID` e
`GOOGLE_CLIENT_SECRET` na VPS (`set-env.sh`) e reiniciar. A tela só diz "veja o docs/operacao.md".
Quem usa o sistema não tem como resolver sozinho.

## O que dá e o que não dá para automatizar
- **Não dá** para pular o Google Cloud: o app OAuth (projeto, Calendar API, tela de consentimento,
  ID do cliente) só se cria no console do Google, com a conta Google de quem instala. O Google não
  tem API para isso.
- **Não vale** usar um app OAuth central do Vendzen para todas as instalações: cada domínio precisa
  do próprio endereço de volta, o app central exigiria a verificação do Google e passaria os tokens
  de todo mundo por um servidor só. Fere o "instalação própria" (ADR 0026).
- **Dá** para tirar tudo o que hoje é servidor: o administrador cola o ID e o segredo numa tela
  guiada, o sistema testa e liga na hora, sem SSH nem reinício.

## Proposta
1. **Tela Admin → Integrações → Google** (`/admin/integracoes`, só platform admin): assistente em
   passos com os links certos do Google Cloud, o endereço de volta já montado com botão **Copiar**
   (`https://SEU-DOMINIO/api/agenda/google/callback`), os escopos a marcar e dois campos (ID do
   cliente e segredo). **Salvar e testar** confere o formato do ID e faz uma troca de teste com o
   Google (credencial recusada → mensagem clara). Depois mostra "Configurado", quem configurou e
   quando, com **Trocar** e **Remover**.
2. **Onde fica:** tabela de plataforma `platform_integrations` (uma linha por provedor: `google`),
   `client_id` em claro e `client_secret_enc` cifrado com `integrationSecretKeys` (mesmo padrão das
   chaves de IA). RLS sem grant para `authenticated`; acesso por `withService`; auditado.
3. **Quem lê:** web e worker passam a pegar a credencial do banco (cache curto, 60 s), com o `.env`
   como reserva. Se os dois existirem, vale o da tela. `googleClient()` vira assíncrono nos 7 lugares
   que o usam. Nada muda para quem já configurou pelo `.env`.
4. **O aviso na Agenda → Google Agenda** muda:
   - para o platform admin: botão **Configurar o Google** que leva direto ao assistente;
   - para os outros: "Peça ao administrador da plataforma para ligar o Google", sem falar em
     variável de ambiente nem em arquivo.
5. **Remover** a credencial não apaga as conexões das pessoas: elas ficam paradas e voltam sozinhas
   quando a credencial voltar (trocar por outro app OAuth exige que cada um conecte de novo; a tela
   avisa).

## Decisões para o dono
- **Quem configura:** só o platform admin, uma vez para a instalação toda (recomendado; é o mesmo
  dono do `.env` hoje). Alternativa: cada empresa cola o próprio app OAuth (mais passos para cada
  cliente, só faz sentido num SaaS com clientes que exigem o próprio Google Cloud).
- **O `.env` continua valendo** como reserva (recomendado, para não quebrar instalações que já
  usam).

## Entregas
- Migration (`platform_integrations` + RLS + grants + auditoria), schema, seed sem segredo real.
- Serviço e action com `requirePlatformAdmin`, teste do segredo com o Google, cache no web e no worker.
- Assistente na tela, botão na Agenda, entrada no `/admin`.
- Testes: banco (sem grant, auditoria), worker (credencial do banco e reserva do `.env`), E2E do
  assistente com o Google falso. ADR 0039, roteiro `fase-8c-verificacao.md`, `docs/operacao.md`,
  CLAUDE.md e as skills `instalar-vendzen`/`operar-vendzen` (passam a mandar para a tela).
