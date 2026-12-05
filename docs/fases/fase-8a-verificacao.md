# Fase 8a — Agenda, página pública e Google (verificação)

Plano: [fase-8-plano.md](fase-8-plano.md) · Decisão: [ADR 0032](../adr/0032-agenda-propria.md) ·
Configurar o Google: [operacao.md, seção 10](../operacao.md).

## O que já foi conferido (automático)

- `pnpm typecheck`, `pnpm lint` e `pnpm test`.
- `packages/core/src/agenda.test.ts` (15 testes), com estes casos:
  - horários livres com fuso, intervalos, antecedência, limite por dia, exceções e "ocupado";
  - textos dos formulários (horários, exceções, perguntas);
  - data local para UTC;
  - o `.ics`.
- `packages/channels/src/google.test.ts` (8 testes), com o Google simulado:
  - troca do código;
  - refresh;
  - freebusy;
  - criar evento com Meet (409 → atualiza);
  - apagar (404/410 contam como feito);
  - token revogado.
- `packages/db/test/agenda.test.ts` (9 testes):
  - quem atende e o retrato do tipo entram sozinhos;
  - o job nasce no mesmo commit;
  - horário dobrado recusado pelo banco;
  - quem marca na agenda de quem;
  - o token do Google nunca é legível;
  - quem vê o contato vê a reunião;
  - ninguém apaga reunião;
  - a cascata da LGPD limpa as reuniões.
- `apps/worker/test/booking.test.ts` (6 testes):
  - evento com Meet e convite por e-mail;
  - job repetido não duplica;
  - remarcar atualiza o evento (SEQUENCE 1);
  - cancelar apaga o evento e manda CANCEL;
  - sem Google;
  - acesso revogado;
  - ligação ao CRM;
  - Google fora do ar até a última tentativa.
- `apps/web/e2e/agenda.spec.ts` (3 testes, na empresa B; rode com
  `E2E_WORKER_JOB_TYPES=booking.sync`):
  - a página pública marca sem login;
  - o worker liga ao contato e manda os e-mails;
  - o gerente vê o tipo e a reunião;
  - o link adulterado não vale;
  - a pessoa cancela pelo link do e-mail;
  - axe sem violações sérias em todas as telas.
- Conferido no navegador (empresa B):
  - criar tipo de reunião com perguntas;
  - página pública com dias e horários;
  - remarcar pelo link;
  - as telas Agenda, Tipos, Horários e Google;
  - os e-mails (confirmação, aviso a quem atende, cancelamento, com `.ics`) no Mailpit local.

**Não testado de verdade:** o Google real (OAuth, Meet). Só com o app OAuth criado; veja o roteiro abaixo.

## Roteiro do dono

Com o Vendzen atualizado na VPS:

1. [ ] Crie o app OAuth do Google e grave as chaves ([operacao.md, seção 10](../operacao.md)).
2. [ ] **Agenda → Google Agenda → Conectar o Google**. Autorize com a sua conta. A tela mostra o seu
       e-mail Google como conectado.
3. [ ] **Agenda → Horários**: ajuste a sua semana (ex.: seg a sex, `09:00-12:00, 14:00-18:00`) e
       ponha uma folga numa data (`25/12/2026: folga`). Salve.
4. [ ] **Agenda → Tipos de reunião → Novo tipo**, com estes campos:
       - "Diagnóstico", 40 min, Google Meet;
       - a pergunta `Empresa *`;
       - "Ao agendar, o lead vai para" uma etapa do funil.

       Crie e clique em **Copiar link**.
5. [ ] Abra o link numa janela anônima (ou no celular):
       - os dias e horários aparecem no seu fuso;
       - um horário ocupado no seu Google Agenda **não** aparece;
       - a data de folga não aparece.
6. [ ] Marque com outro e-mail seu. Aparece "Reunião confirmada". Em menos de um minuto:
       - o evento aparece no seu Google Agenda, com o link do Meet;
       - o e-mail de confirmação chega, com o convite (.ics) e os links de remarcar e cancelar;
       - você recebe o aviso "Nova reunião".
7. [ ] Em **Agenda**, a reunião está na semana; ao abrir, aparecem o contato, o lead (na etapa
       escolhida), as respostas e o Meet.
8. [ ] Pelo link do e-mail, **Escolher outro horário**: o evento muda no Google e chega o e-mail de
       remarcação.
9. [ ] Pela tela da equipe, **Cancelar** com um motivo: o evento some do Google e a pessoa recebe o
       cancelamento com o motivo.
10. [ ] Marque e, depois do horário, abra a reunião: aparecem **Realizada** e **Não compareceu**.
11. [ ] Entre como atendente: ele vê e configura só a agenda dele. Como leitor: vê as reuniões, sem
        botões.
