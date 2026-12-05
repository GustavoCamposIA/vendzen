# ADR 0034 — Atualizações pela tela (vigia na VPS)

- Status: aceito (2026-12-04), Fase 9. Plano: [fase-9-plano.md](../fases/fase-9-plano.md). Base: [ADR 0025](0025-producao-vps.md) e [ADR 0026](0026-codigo-aberto-instalacao-propria.md).

## Contexto
Atualizar a instalação própria exigia terminal: `bash infra/update.sh` na VPS, ou pedir ao Claude
Code de lá. O dono quer ver dentro do Vendzen que há versão nova, o que muda, e atualizar com um clique.

O app roda num contêiner sem acesso ao Docker nem ao git da VPS, e deve continuar assim. Dar ao
contêiner o socket do Docker seria dar root da VPS a qualquer falha no app.

## Decisão

### 1. Vigia fora dos contêineres
- `infra/vigia.sh` roda pelo cron da VPS a cada minuto, como root (`/etc/cron.d/vendzen-vigia`).
- A cada giro ele:
  - dá sinal de vida;
  - encerra o pedido que ficou pela metade;
  - expira o pedido velho;
  - pega um pedido da fila;
  - verifica sozinho uma vez por dia (às 4h, depois do backup das 03:30).
- **O app só registra pedidos e lê o estado.** Ele nunca chega ao Docker nem ao git.
- **Nada que vem do banco vira comando.**
  - O pedido tem só o tipo (`verificar` ou `atualizar`), sem versão nem parâmetro.
  - A versão é sempre a do `main` (`@{upstream}`), como no `update.sh`.
  - Os valores vão ao psql como variáveis (`-v nome=valor` → `:'nome'`), nunca colados no SQL.
- Trava com `flock`: um giro por vez. Uma atualização longa (compilar leva até 20 min) segura os
  giros seguintes, e o vigia manda sinal de vida a cada 30 s enquanto isso.

### 2. Tabelas da plataforma
Sem `organization_id`, como `platform_settings`: RLS ligada, nenhum grant para `authenticated`, só
`service_role`.
- `platform_update_state`: uma linha com:
  - a versão em uso e a mais nova;
  - o que mudou (até 50 commits) e o total;
  - se mexe no banco (`supabase/migrations` no diff);
  - se as imagens da versão estão prontas no GHCR (`docker manifest inspect`);
  - a hora da verificação e o erro dela;
  - o sinal de vida do vigia.
- `platform_update_requests`:
  - a fila e o histórico, auditados por trigger;
  - **um pedido aberto por vez** (índice único parcial);
  - pedido na fila há mais de 15 min expira, para não rodar depois de surpresa.

### 3. Andamento e resultado
- Com `VENDZEN_PROGRESS=1`, o `update.sh` marca cada etapa com `::vendzen-etapa <nome>` (backup,
  codigo, imagens, app). O vigia grava a etapa e guarda o registro em
  `/var/log/vendzen-update-<data>-<pedido>.log`, com rotação semanal.
- Os resultados possíveis:
  - `ok`;
  - `voltou`: o app novo não subiu e o `update.sh` voltou para a versão anterior;
  - `falhou`: a última linha `ERRO` vira a mensagem;
  - `expirado`.
- A tela recebe o fim do registro (150 linhas, sem cores).
- Pedido que ficou `rodando` quando a VPS reiniciou vira `falhou`, com o aviso de conferir a
  versão em uso.

### 4. Tela e aviso
- **Admin → Atualizações** (`/admin/atualizacoes`), só para o platform admin, com MFA conforme a
  plataforma. A tela mostra:
  - a versão em uso e a mais nova, e o que muda;
  - se a atualização mexe no banco e se vai compilar;
  - **Verificar agora** e **Atualizar agora**, este com confirmação;
  - o andamento por etapa, consultando `/api/admin/updates` a cada 3 s;
  - o histórico e o registro da última atualização.
- As regras dos botões ficam na função pura `updateStatus` (`@vendzen/core`), e a action
  revalida as mesmas regras.
- Vigia sem sinal há mais de 3 min bloqueia os pedidos e mostra o comando para conferir. Vigia que
  nunca deu sinal mostra o comando de instalar.
- Aviso de versão nova:
  - na barra lateral, só para o platform admin ("Atualização disponível");
  - um ponto no link do admin.
  - Sem e-mail.
- Enquanto o app reinicia, o Caddy mostra "Atualizando o Vendzen" (`handle_errors` 502/503/504,
  `infra/caddy/manutencao.html`), uma página que tenta de novo a cada 10 s. Para `/api`, `/auth` e
  `/storage` ele responde com JSON `unavailable` e `Retry-After`. A tela de atualizações tolera esse
  intervalo e recarrega quando o pedido termina.

### 5. Instalação do vigia
- O `install.sh` instala o vigia.
- Numa VPS antiga, a primeira atualização ainda roda o `update.sh` velho, que não conhece o vigia.
  Por isso:
  - o `update.sh` novo instala o vigia no fim, se faltar;
  - na primeira vez, `bash infra/vigia.sh --install` resolve. A skill `operar-vendzen` faz isso.
- `bash infra/vigia.sh --status` mostra o estado e os últimos pedidos no terminal.

## Consequências
- Atualizar não exige terminal; o terminal continua valendo (`update.sh` não mudou de contrato).
- Só o código do `main` roda. Escolher uma versão ou voltar pela tela fica de fora: voltar depende
  de migrations compatíveis, e isso continua sendo do terminal (`restore.sh`).
- Postgres, WAHA e Caddy (imagens fixas no compose) não entram: mudam só com o código que mudar o compose.
- Mudar o `Caddyfile` sem mudar o serviço no compose não recria o Caddy. Ao mexer no Caddyfile,
  `vzn restart caddy` (ou mude o serviço junto, como esta fase fez com o volume novo).
- O vigia é testado contra o banco local com um repositório git temporário e um `update.sh` falso
  (`packages/db/test/atualizacoes.test.ts`, trocas `VIGIA_*`).
