# Fase 7 — Escritório dos agentes de IA (verificação)

Plano: [fase-7-plano.md](fase-7-plano.md) · Decisão: [ADR 0030](../adr/0030-escritorio-dos-agentes.md).

## O que já foi conferido (automático)

- `pnpm typecheck` e `pnpm lint`.
- `packages/core/src/escritorio.test.ts` (5 testes): prioridade dos estados, execução presa há mais de
  3 minutos, "passou para humano" e "com problema" somem sozinhos, frases e visual fixo por agente.
- `apps/web/e2e/escritorio.spec.ts` (2 testes, na empresa B, só leitura):
  - o gerente chega pelo menu, vê "Assistente de vendas" e não vê o agente da empresa A;
  - uma execução "em andamento" faz a sala mudar para **Pensando** sem recarregar (sinal `ai_run`);
  - o painel abre com "Agora", o contador de segundos e as últimas ações; axe sem violação sérias, com o
    painel fechado e aberto;
  - o leitor não vê o item no menu e recebe "Acesso negado" pela URL.
- Na tela, com dados de teste na empresa B (apagados depois): Livre, Pensando, Passou para humano, Com
  problema e Pausado desenhados como no plano.

O isolamento entre empresas e a regra de quem entra ficam no E2E, porque o serviço só usa
`withUser` (a RLS das tabelas já tem teste próprio em `packages/db/test`).

## Roteiro do dono

Com o Vendzen atualizado e pelo menos um agente publicado num número conectado:

1. [ ] Menu **Agente de IA → Escritório**. Cada agente aparece numa sala com o nome na placa e o estado
       no selo.
2. [ ] Mande uma mensagem do seu celular para o número do agente. Em poucos segundos o boneco senta e
       digita, com o balão "…" (**Pensando**). Depois da resposta, ele fica **Atendendo**, com o número
       de conversas no canto da sala.
3. [ ] Clique no agente: o painel mostra "Agora", a conversa com o seu nome (o link abre a Inbox), as
       últimas ações (com "Salvar lead", "Buscar na base" quando ele usou) e os números de hoje.
4. [ ] Peça para falar com um humano. O boneco levanta e leva a pasta (**Passou para humano**) por cerca
       de 1 minuto.
5. [ ] Em Agentes, pause o agente: no escritório a sala apaga (**Pausado**). Reative.
6. [ ] Entre como atendente ou leitor: o item Escritório não aparece no menu.
7. [ ] No celular (tela estreita), as salas ficam uma embaixo da outra e o painel ocupa a tela.
