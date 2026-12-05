# Fase 9 — Atualizações pela tela (plano)

- Status: **aprovado** pelo dono em 2026-12-04 ("Pode começar"). Decisão: [ADR 0034](../adr/0034-atualizacoes-pela-tela.md).
  Verificação: [fase-9-verificacao.md](fase-9-verificacao.md).
- Decisões (aceitas como propostas):
  - só o **administrador da plataforma** atualiza;
  - **sem atualização automática**: o sistema verifica sozinho, mas só atualiza quando alguém clica;
  - verificação automática **uma vez por dia**, de madrugada, depois do backup das 03:30;
  - o aviso de versão nova aparece **na barra lateral** de quem é administrador da plataforma (sem e-mail).

## Objetivo
Uma aba **Admin → Atualizações** dentro do Vendzen. Ela mostra se há versão nova e o que mudou, e tem o
botão **Atualizar agora**. A atualização é a mesma do terminal (`infra/update.sh`):
1. backup;
2. código novo;
3. imagens prontas do GitHub (ou compiladas na VPS);
4. banco;
5. app.

Se a versão nova não subir, o sistema volta sozinho para a anterior. Ninguém precisa entrar na VPS nem
abrir o Claude para atualizar.

## A regra de segurança: o app nunca roda o script
O app fica num contêiner. Para atualizar sozinho, ele precisaria controlar o Docker da VPS, o que
equivale a ter root na máquina: qualquer falha no site viraria a invasão do servidor. Por isso:

- **O vigia** (`infra/vigia.sh`) é uma tarefa do sistema na VPS, fora dos contêineres.
  - Roda a cada minuto pelo cron (`/etc/cron.d/vendzen-vigia`), com trava (`flock`) para nunca rodar
    duas vezes ao mesmo tempo.
  - Lê no banco se alguém pediu "verificar" ou "atualizar", faz o trabalho e grava de volta o
    andamento e o resultado.
- **O app só registra o pedido e mostra o que o vigia gravou.** Ele não fala com o Docker nem com o
  git, e não manda comando.
- **O pedido não leva parâmetro nenhum**, só o tipo (`verificar` ou `atualizar`). O vigia decide
  sozinho a versão: sempre o último commit do `main`, como o `update.sh` já faz. Nada que vem do banco
  vira comando no terminal.
- **Pedido velho é ignorado.** Pedido com mais de 15 minutos (vigia parado, VPS desligada) não roda
  depois de surpresa: fica como "expirado".
- **Um por vez.** Pedido novo com atualização em andamento é recusado pelo banco.
- **Quem pode:**
  - só o administrador da plataforma, com a verificação em duas etapas (como o resto de `/admin`);
  - o pedido fica auditado (quem, quando);
  - as tabelas não têm grant para `authenticated`.

## Como funciona

### O vigia, a cada minuto
1. **Sinal de vida:** grava a hora, a versão em uso (`git rev-parse HEAD`) e a versão do próprio vigia.
   A tela usa isso para dizer "vigia funcionando" ou "sem sinal do vigia há 12 min".
2. **Verificar** (no pedido ou uma vez por dia):
   - `git fetch`;
   - a versão mais nova;
   - a lista do que mudou (título dos commits, até 50);
   - se a versão nova mexe no banco (migrations);
   - se as imagens dela já estão prontas no GitHub (`docker manifest inspect`) ou se vai ser compilada
     na VPS, que leva 10 a 20 min.
3. **Atualizar** (no pedido):
   - roda o `update.sh` e grava cada etapa conforme ela acontece: backup → código → imagens → banco e
     app → pronto;
   - guarda as últimas linhas do registro;
   - no fim, grava o resultado: **atualizado**, **voltou para a versão anterior** (o app novo não
     subiu) ou **falhou** (com o motivo).

### A tela Admin → Atualizações
- **Versão em uso e versão mais nova**, com data. Quando há versão nova:
  - a lista do que mudou;
  - "mexe no banco" (quando é o caso);
  - "imagens prontas" ou "vai compilar na VPS (10–20 min)".
- **Verificar agora:** a resposta chega em até 1 minuto (o próximo giro do vigia).
- **Atualizar agora**, com confirmação. O aviso diz:
  - o sistema fica fora do ar por cerca de 1 minuto;
  - o backup é feito antes;
  - volta sozinho se der errado.

  O botão fica desligado quando: não há versão nova, já tem uma atualização rodando, ou o vigia está
  sem sinal.
- **Andamento ao vivo**, passo a passo.
  - O site reinicia no meio, então a tela consulta o andamento a cada 3 s e aguenta a queda: mostra
    "reiniciando, já volta…" e continua sozinha quando o site volta.
  - O andamento fica no banco, que não reinicia na atualização.
- **Histórico:** cada verificação e atualização, com quem pediu, quando, de qual versão para qual e o
  resultado. As últimas linhas do registro ficam num "ver detalhes".
- **Sem vigia** (instalação antiga ainda não atualizada, ou o computador de desenvolvimento): a tela
  explica que o vigia chega na próxima atualização pelo terminal e mostra o comando.

### Fora do ar por 1 minuto
Durante o reinício, quem estiver usando hoje recebe um erro do Caddy. Na fase, o Caddy passa a mostrar
uma página simples "Atualizando o Vendzen, volta em instantes" quando o app não responde (502/503). A
página recarrega sozinha.

### A primeira vez
- **VPS nova:** o `install.sh` já instala o vigia.
- **VPS já instalada:** o `update.sh` passa a instalar o vigia se não houver. Basta uma última
  atualização pelo terminal ou pelo Claude; dali em diante, é pela tela.
- O vigia está no repositório, então cada atualização também atualiza o vigia.

## Banco (migration nova)
- `platform_update_state`, uma linha, igual a `platform_settings`, com:
  - versão em uso e versão mais nova;
  - lista do que mudou (jsonb);
  - mexe no banco;
  - imagens prontas;
  - hora da última verificação;
  - último sinal do vigia e versão do vigia.
- `platform_update_requests`, com:
  - tipo (`verificar` ou `atualizar`) e quem pediu;
  - status: `pendente`, `rodando`, `ok`, `voltou`, `falhou`, `expirado`;
  - etapa atual, de qual versão para qual, as últimas linhas do registro e as horas.
- Índice único parcial: no máximo um pedido `pendente` ou `rodando` de cada vez.
- Dados da plataforma, sem `organization_id`, como `platform_settings`: RLS ligada e nenhum grant para
  `authenticated`. O app lê e grava pelo `withService`, como as outras telas de `/admin`.
- O vigia grava pelo `psql` dentro do contêiner do banco (`docker compose exec db`), com SQL fixo no
  script.
- Auditoria por trigger nos pedidos.
- Compatível com o código anterior: só tabelas novas.

## Etapas
1. Migration, tipos e a regra pura `updateStatus` em `@vendzen/core`: vigia vivo, pode atualizar, texto
   de cada etapa. Testes.
2. `infra/vigia.sh` e a instalação pelo `install.sh` e pelo `update.sh`:
   - `update.sh` escreve as etapas num formato que o vigia lê;
   - `shellcheck` no CI;
   - o smoke test do CI roda o vigia uma vez ("verificar").
3. Tela **Admin → Atualizações**:
   - rota de andamento (`/api/admin/updates`, só administrador da plataforma);
   - aviso na barra lateral;
   - página "Atualizando" no Caddy.
4. Testes de banco: ninguém além do serviço lê ou grava; um pedido por vez; pedido velho expira. E2E da
   tela com estado simulado (axe).
5. ADR 0034, CLAUDE.md, `docs/operacao.md`, skill `operar-vendzen` (o que fazer quando a tela diz
   "sem sinal do vigia" ou "voltou para a versão anterior") e o roteiro do dono.

## Fora desta fase
- Atualizar sozinho, sem ninguém clicar.
- Escolher uma versão específica ou voltar para uma versão antiga pela tela. A volta automática
  continua quando a versão nova falha; voltar à mão segue pelo terminal (`restore.sh`).
- Atualizar o Postgres, o WAHA ou o Caddy (as imagens fixas no compose). Continuam mudando junto com o
  código, como hoje.
