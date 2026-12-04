# Fase 5d — Roteiro de verificação

Código aberto (MIT) e instalação guiada pelo Claude. Plano: [fase-5d-plano.md](fase-5d-plano.md) ·
decisões: [ADR 0026](../adr/0026-codigo-aberto-instalacao-propria.md).

## 0. Automático (feito no desenvolvimento)

- [x] `pnpm lint`, `pnpm typecheck`, `pnpm test` (core 175, ai 12, channels 15, web 3).
- [x] Banco: `rbac-and-audit.test.ts` 15/15. Com a criação fechada, a conta comum não cria empresa e o
      platform admin cria.
- [x] E2E `instalacao-propria.spec.ts` 2/2 e `foundation.spec.ts` 10/10 na build de produção:
  - sem convite não cria conta;
  - com convite cria, cai em "Falta um convite" e não vê o formulário;
  - o admin vê as duas chaves desligadas.
- [x] Provedor de IA falso recusado em produção e liberado só com `VENDZEN_ALLOW_FAKE_AI=1`
      (`fake-guard.test.ts`). Era o motivo do CI vermelho desde a Fase 4a.
- [x] `shellcheck` limpo em `infra/*.sh` e `infra/db/*.sh` (também no CI).
- [x] `install.sh --check` num Ubuntu 24.04 (contêiner):
  - tudo OK → código 0;
  - domínio sem DNS → FALHA, código 2;
  - porta 80 ocupada → FALHA com o nome do processo, código 2.
- [x] Banco novo (projeto `vendzen-smoke`): `migrate.sh` aplica as 13 migrations. Com o cadastro
      fechado, a **primeira** conta cria a empresa e a segunda é recusada (`org_creation_closed`).
- [x] `set-env.sh`:
  - `--check` e `--show` funcionam;
  - recusa senha por parâmetro, mostrar a senha, mexer na `DATA_ENCRYPTION_KEY` e `--secret` sem
    terminal;
  - senha com `$`, `#` e espaço chega literal ao Auth.
- [x] Imagens: sem imagem publicada, o `ensure_images` compila e o app sobe saudável. Resultado do
      smoke no fim desta página.

## A. Antes de abrir o repositório (dono)

1. [ ] Ler o `README.md` como alguém que nunca viu o projeto. Ajustar o que soar estranho.
2. [ ] Decidir o e-mail dos commits antigos (ADR 0026, Consequências): deixar ou reescrever antes de
       abrir.
3. [ ] GitHub → Settings → General → Danger Zone → **Change visibility → Public**.
4. [ ] Settings → Code security → ligar **Private vulnerability reporting** (o `SECURITY.md` aponta
       para ele).
5. [ ] Esperar o CI do último commit ficar verde (Actions). O job **Imagens no GHCR** publica
       `vendzen-web` e `vendzen-worker`.
6. [ ] Em github.com/GustavoCamposIA?tab=packages, abrir cada pacote → Package settings → confirmar
       **Public**. Se estiver privado, o instalador compila na VPS (funciona, mas demora).

## B. Instalação guiada numa VPS limpa (dono, seguindo só o README)

Isto substitui a parte B do roteiro da 5c.

1. [ ] VPS Ubuntu 24.04 nova (4 GB). Entrar por SSH e seguir os passos 2 e 3 do README: instalar o
       Claude Code pelo instalador oficial e abrir o Claude em `/opt/vendzen` (ADR 0029).
2. [ ] Fazer o login (link no navegador do PC) e colar o prompt de instalação do README.
       → o Claude clona em `/opt/vendzen/app`, cria a swap se precisar e lê o roteiro da skill.
3. [ ] O Claude se apresenta, avisa que vai pedir aprovação a cada comando e roda o
       `install.sh --check`.
4. [ ] Ele pergunta o domínio e explica o registro A para o seu painel. Depois espera o DNS
       conferindo de tempos em tempos.
5. [ ] Ele pergunta o SMTP **sem pedir a senha**. Na primeira rodada o instalador para com o código 3,
       e ele explica como abrir a segunda janela e rodar `set-env.sh --secret SMTP_PASS`.
6. [ ] O instalador roda até o fim, com as etapas `[n/8]`. Na etapa 6, "imagens … baixadas" (não
       "Compilando aqui").
7. [ ] `https://SEU-DOMINIO` abre com cadeado. A primeira conta cria a empresa. Uma segunda conta, sem
       convite, recebe "Novos cadastros estão fechados".
8. [ ] O Claude roda o `admin-grant.sh`, guia o MFA, o QR do WhatsApp e a chave de IA **pela tela**.
       Ele nunca pede a chave no chat.
9. [ ] Ele dá o comando `scp` para baixar o `.env` e roda um backup de teste.
10. [ ] Em nenhum momento ele mostra o conteúdo do `.env` nem pede segredo no chat.
11. [ ] Numa sessão nova do Claude: **atualizar o Vendzen** → `update.sh --check` (já está na mais
        nova). **O Vendzen caiu** (depois de `vzn stop web`) → ele acha e sobe de novo.

## Resultado do smoke de imagens (local)

- Sem imagem publicada (repositório ainda privado), o `ensure_images` avisou e compilou:
  `ghcr.io/gustavocamposia/vendzen-web:sha-<commit>` (420 MB) e `-worker` (2,05 GB).
- `up -d --no-build`: `web` e `worker` saudáveis.
- `admin-grant.sh` pelo `lib.sh` funcionou: "primeira@exemplo.test agora é platform admin".
- Projeto `vendzen-smoke` desmontado (contêineres, volumes e imagens). O dev ficou intacto.
- Não testado aqui, porque precisa de uma VPS Linux de verdade: o `install.sh` completo (apt, ufw,
  swap, cron), o prompt de instalação do README, o `update.sh` e a conversa com o Claude. Isso é a parte B acima.
