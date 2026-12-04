# ADR 0030 — Escritório dos agentes de IA

- Status: aceito (2026-12-04), Fase 7. Plano: [fase-7-plano.md](../fases/fase-7-plano.md).

## Contexto
O gerente acompanhava os agentes de IA por tabelas (Execuções, Uso). O dono pediu um "escritório
virtual": cada agente numa sala, mostrando o que está fazendo, para bater o olho e saber quem trabalha,
quem está parado e por quê.

## Decisão
1. **Só leitura, só agentes de IA.** A tela `/ia/escritorio` (permissão `ai.runs.view`) não muda nada;
   clicar abre um painel com o estado, as conversas, as últimas ações e os números do dia, com links para
   as telas que já existem. Atendentes humanos, automações e botões de ação ficaram de fora.
2. **Sem migration.** O estado sai do que o sistema já grava: `ai_agents` (pausado, versão publicada),
   a chave de conversa, o orçamento do mês (`evaluateBudget`), `ai_agent_runs` (em andamento, última
   terminada), as conversas abertas com o agente e os passos do turno (`agent_turn_traces`, para leads
   salvos e ferramentas usadas). Execuções da aba Testar não contam.
3. **Regra pura em `@vendzen/core`** (`officeState`): pausado → sem versão → sem chave → orçamento →
   pensando → passou para humano → com problema → atendendo → livre. Execução "em andamento" há mais de
   3 minutos é tratada como presa. "Passou para humano" fica 1 minuto e "com problema" 10; a regra
   devolve `until` e a tela recarrega nessa hora.
4. **Tempo real pelos sinais que já existem** (`ai_run`, `ai_alert`, `conversation`, ADR 0011): a tela
   relê pelo servidor. Nenhum sinal novo.
5. **Pixel art própria.** Bonecos, móveis e salas são desenhados no código
   (`components/ai/office/sprites.ts`) num `<canvas>` de 64×48 ampliado com `image-rendering: pixelated`.
   Nada de pacote de imagens de terceiros (repositório público, MIT). As cores da marca vêm das variáveis
   do tema; o visual de cada agente sai do id (`officeLook`).
6. **Acessível e leve.** O canvas é decoração (`aria-hidden`); cada sala é um botão com o nome e o estado
   em texto. Animação a ~6 quadros por segundo, parada com `prefers-reduced-motion`.

## Consequências
- Mudou o que conta como estado do agente (um status novo de execução, um bloqueio novo)? Ajuste
  `officeState` e os testes dele; a tela segue sozinha.
- O custo do dia no painel segue a regra do provedor: "não medido" no intermediário/personalizado
  (ADR 0028).
- Com muitos agentes, a tela faz duas consultas por agente (conversas e últimas execuções). Se passar de
  algumas dezenas, vale juntar numa consulta só.
