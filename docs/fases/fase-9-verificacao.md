# Fase 9 — Atualizações pela tela (verificação)

Plano: [fase-9-plano.md](fase-9-plano.md) · Decisão: [ADR 0034](../adr/0034-atualizacoes-pela-tela.md).

## O que já foi conferido (automático)

- `pnpm typecheck`, `pnpm lint` e `pnpm test`.
- `shellcheck` em todos os scripts de `infra/`, incluindo o `vigia.sh`.
- `packages/core/src/atualizacoes.test.ts`:
  - o que os botões podem fazer: vigia nunca instalado, sem sinal, pedido aberto, já na versão mais nova;
  - leitura tolerante da lista do que mudou.
- `packages/db/test/atualizacoes.test.ts`:
  - **banco:** `authenticated` não lê nem grava as duas tabelas; o pedido é auditado; só um pedido
    aberto por vez;
  - **vigia** (o próprio `infra/vigia.sh`, contra o banco local, com um repositório git temporário e um
    `update.sh` falso):
    - sinal de vida;
    - a verificação: o que mudou (inclusive título com aspas e ponto e vírgula) e se mexe no banco;
    - pedido pela metade vira "falhou" e pedido velho expira sem rodar;
    - atualização concluída (etapas, registro sem os marcadores), "voltou" e "falhou" (mensagem do `ERRO`, sem cores).
- `apps/web/e2e/atualizacoes.spec.ts` (Playwright + axe), fazendo o papel do vigia no banco:
  - sem vigia: aviso com o comando de instalar e botões desligados;
  - com versão nova: o que muda, a confirmação, o andamento por etapa, a recarga sozinha no fim, o
    histórico e o registro;
  - quem não é admin da plataforma recebe 403 na tela e na consulta.
- Caddy (`caddy:2.10-alpine` com o `Caddyfile` de produção e o app fora do ar):
  - as telas recebem a página "Atualizando o Vendzen" com 503 e `Retry-After`;
  - `/api` recebe JSON `unavailable` com 503.

## Roteiro do dono (na VPS de produção)

Esta é a primeira versão com o vigia. A VPS ainda tem o `update.sh` antigo, então a primeira vez é pelo
terminal (ou pelo Claude Code da VPS, pedindo "atualizar o Vendzen"):

1. Atualizar e instalar o vigia:
   ```bash
   cd /opt/vendzen/app && bash infra/update.sh && bash infra/vigia.sh --install
   ```
2. Em até 1 minuto, rode `bash infra/vigia.sh --status`. Deve mostrar "vigia: <hora de agora>" e a
   versão em uso.
3. No Vendzen, entre como admin da plataforma e abra **Admin → Atualizações**:
   - "Em dia", a versão em uso igual à mais nova, sem aviso de vigia;
   - clique em **Verificar agora**: em até 1 minuto aparece "Concluída" no histórico.
4. Na próxima versão publicada no GitHub (ou no dia seguinte, depois das 4h):
   - aparece **Atualização disponível** na barra lateral;
   - **Atualizar agora** pede confirmação;
   - o andamento passa por backup → código → imagens → app.
5. Na etapa "app", abra o Vendzen numa aba anônima: aparece "Atualizando o Vendzen" e a página volta
   sozinha.
6. No fim, o histórico mostra "Concluída" com as duas versões, e o registro da última atualização
   abre. O WhatsApp continua conectado e as mensagens chegam.
