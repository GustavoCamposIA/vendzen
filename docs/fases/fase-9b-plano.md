# Fase 9b — Backups pela tela (plano)

Status: **aprovado** pelo dono em 2026-12-06, com a opção "Guardar". Decisão:
[ADR 0041](../adr/0041-backups-pela-tela.md). Roteiro: [fase-9b-verificacao.md](fase-9b-verificacao.md).
Base: [ADR 0025](../adr/0025-producao-vps.md) e [ADR 0034](../adr/0034-atualizacoes-pela-tela.md).

## O pedido
"Ver quanto de espaço os backups estão ocupando na VPS e ter a opção de excluir backups, mantendo só os
que eu quero para liberar espaço."

## O que já existe
- `infra/backup.sh` (cron 03:30): pasta por backup em `/opt/vendzen/backups/daily`; aos domingos, cópia
  por links em `weekly`. Rotação: 7 diários e 4 semanais. Nenhuma tela.
- O vigia (Fase 9) roda a cada minuto como root e já atende pedidos da tela de atualizações.

## Proposta
1. **Admin → Backups**: disco da VPS (total, usado, livre, quanto os backups ocupam, aviso abaixo de
   10% livre), lista com data, tipo, tamanho, "libera se apagar" e situação; seleção com o total que
   libera; **Apagar selecionados** com confirmação; histórico dos pedidos.
2. **Guardar** (decisão do dono: sim): tira o backup da rotação (`backups/kept`), fica até apagar.
3. **Vigia**: mede o disco e a pasta, faz os pedidos; confere o caminho e que ele existe; nunca apaga o
   mais novo nem o completo mais novo; não mexe no meio de um backup (trava dividida).

## Entregas
- Migration `platform_backup_state` + `platform_backup_requests` (plataforma, sem grant), schema.
- `@vendzen/core` `backups.ts` + testes; serviço, action e tela em `/admin/backups`.
- `vigia.sh --backups` (versão 2) e `backup.sh` (pasta `kept`, trava); teste do vigia numa pasta falsa
  (`packages/db/test/backups.test.ts`); E2E `backups.spec.ts`.
- ADR 0041, roteiro, `docs/operacao.md`, skill `operar-vendzen`, CLAUDE.md.
