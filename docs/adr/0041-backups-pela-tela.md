# ADR 0041 — Backups pela tela

- Status: aceito (2026-12-06), Fase 9b. Plano: [fase-9b-plano.md](../fases/fase-9b-plano.md). Base:
  [ADR 0025](0025-producao-vps.md) (backup na VPS) e [ADR 0034](0034-atualizacoes-pela-tela.md) (vigia).

## Contexto
O `backup.sh` guarda 7 diários e 4 semanais em `/opt/vendzen/backups`. O dono quer ver, sem terminal,
quanto espaço os backups ocupam na VPS e apagar os que não quer para liberar disco, mantendo os que
escolher. A rotação apagava qualquer backup depois de 7 dias (diário) ou 4 semanas (semanal), mesmo um
que ele quisesse manter.

## Decisão
- **Admin → Backups** (`/admin/backups`, só platform admin): disco da VPS (total, usado, livre, quanto
  os backups ocupam), lista de backups com tamanho e "libera se apagar", apagar selecionados (com
  confirmação) e **Guardar** em cada linha.
- **Mesmo modelo das atualizações (ADR 0034)**: o app só lê `platform_backup_state` e grava pedidos em
  `platform_backup_requests` (RLS sem grant para `authenticated`, `withService`, pedido auditado).
  Quem mexe na pasta é o `infra/vigia.sh`, como root, fora dos contêineres.
- **O pedido leva um caminho** (diferente das atualizações, que não têm parâmetro). Defesa em camadas:
  check da tabela (`^(daily|weekly|kept)/vendzen-[0-9]{8}-[0-9]{6}$`), o vigia confere o mesmo formato,
  que a pasta existe e não é link simbólico, e só então apaga ou move. Nenhum caminho vira comando
  fora disso.
- **Nunca apagados**: o backup mais novo (pode estar sendo feito) e o completo mais novo (o que salva a
  instalação). Regras puras em `@vendzen/core` (`backups.ts`) para a tela e a action; o vigia repete
  em bash.
- **Guardar** = mover para `backups/kept`, fora da rotação. Fica até o dono apagar. Só backup completo,
  e só uma cópia por horário.
- **Espaço real**: o semanal é `cp -al` do diário de domingo. O vigia mede com `du` (cada arquivo uma
  vez) e "libera se apagar" soma só os arquivos de link único; a tela avisa que apagar só uma das cópias
  não libera nada e soma certo a seleção (`selectionFreesBytes`).
- **Quando mede**: o disco a cada giro (`df`); a lista quando a impressão da pasta (nomes, tamanhos e
  links dos arquivos) muda ou depois de um pedido.
- **Processo à parte** (`vigia.sh --backups`): um erro nos backups não segura as atualizações. Trava
  `/run/vendzen-backups.lock` dividida com o `backup.sh`: nada se apaga nem se mede no meio de um
  backup. Pedido não pego em 15 minutos expira.

## Consequências
- O dono libera disco sozinho e mantém backups importantes por quanto tempo quiser (eles ocupam disco
  até ele apagar: a tela mostra o espaço).
- Apagar não tem volta. A confirmação lista os backups e o espaço; o histórico mostra quem pediu.
- Migration compatível com o código anterior (só tabelas novas). O vigia novo (versão 2) chega com a
  atualização, sem passo manual.
