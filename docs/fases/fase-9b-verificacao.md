# Fase 9b — Backups pela tela (verificação)

Plano: [fase-9b-plano.md](fase-9b-plano.md) · Decisão: [ADR 0041](../adr/0041-backups-pela-tela.md).

## O que já foi conferido (automático)

- `packages/core/src/backups.test.ts`: lista do vigia só com caminhos válidos e na ordem; o mais novo e
  o completo mais novo protegidos; guardar recusa o incompleto, o já guardado e a segunda cópia; a soma
  do que libera conta as cópias por link uma vez só; tamanhos em pt-BR.
- `packages/db/test/backups.test.ts`: `authenticated` não lê nem pede; um pedido aberto por backup;
  caminho fora do formato é recusado pelo banco; o pedido é auditado. Roda o `vigia.sh --backups` de
  verdade numa pasta falsa (semanal por links): mede disco e pasta, não mede de novo sem mudança,
  recusa apagar o mais novo e o completo mais novo, apaga os outros com o espaço liberado, guarda em
  `kept`, recusa guardar incompleto e expira pedido velho sem agir.
- `packages/db/test/atualizacoes.test.ts`: o giro normal do vigia (versão 2) também mede o disco.
- `apps/web/e2e/backups.spec.ts` (Playwright + axe): sem vigia, nada se pede; com vigia, espaço e aviso
  de disco cheio, mais novo travado, aviso de cópia dividida, total da seleção, confirmação, pedidos na
  fila, guardar, e a tela recarrega sozinha com o resultado do vigia; quem não é admin da plataforma
  recebe 403.

## Roteiro do dono (na VPS)

1. Atualize em **Admin → Atualizações**.
2. Abra **Admin → Backups**. Em até 1 minuto aparecem o disco e a lista (se aparecer "Medindo os
   backups", recarregue).
3. Confira os números: "Backups ocupam" deve bater com `du -sh /opt/vendzen/backups` no terminal.
4. Clique em **Guardar** num backup antigo. Em até 1 minuto ele aparece como "Guardado" e o pedido como
   "Feito" no histórico.
5. Marque um ou dois backups antigos, veja "Libera cerca de …" e clique em **Apagar selecionados**.
   Confirme. Em até 1 minuto eles somem, o histórico mostra "liberou …" e o "Livre" aumenta.
6. Confira que o mais novo não pode ser marcado ("Fica sempre").
7. Opcional, no terminal: `sudo bash /opt/vendzen/app/infra/vigia.sh --status` mostra os backups e os
   últimos pedidos.
