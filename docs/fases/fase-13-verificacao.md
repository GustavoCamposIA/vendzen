# Fase 13 — roteiro de verificação

## Automático
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (core: `radar.test.ts`).
- `pnpm test:db`: `packages/db/test/memoria-radar.test.ts`, `lgpd.test.ts` (memória e sentimento no apagamento),
  isolamento entre tenants (fixtures `contact_memories` nos dois).
- Worker: `apps/worker/test/memoria-sentimento.test.ts`.
- E2E: `apps/web/e2e/memoria-radar.spec.ts`.

## Na VPS (depois de Admin → Atualizações)
1. **Agentes → um agente → nova versão**: a ferramenta **Lembrar do contato** aparece ligada no rascunho
   novo. Publique. (No **Hub de modelos**, os agentes de pacote mostram "modelo novo": atualizar cria
   rascunho, nunca troca o publicado.)
2. Do seu celular, mande para o número com IA: "prefiro ser atendido depois das 18h". Abra o contato em
   **CRM → Contatos**: o cartão **Memória** mostra a lembrança com o nome do agente.
3. Mande outra mensagem perguntando um horário: a resposta leva em conta o "depois das 18h".
4. No cartão **Memória**, acrescente uma lembrança à mão e apague-a (como gerente, apague também a do agente).
5. **Configurações → IA → Leitura de sentimento → Ligar**.
6. Numa conversa atendida por gente, mande "estou muito irritado, ninguém me responde". Espere 10 min
   (o worker lê a conversa): **Atendimento → Radar** mostra "Cliente irritado", com o motivo.
7. Deixe uma conversa de gente sem resposta por 15 min: aparece "Cliente esperando resposta"; em 1 h
   fica vermelha. Responda: some do radar.
8. **IA → Uso**: as leituras de sentimento aparecem no gasto do mês.
9. LGPD: aprove um apagamento de um contato de teste com memória: a memória some do contato.
