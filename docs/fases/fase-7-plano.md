# Fase 7 — Escritório dos agentes de IA (plano)

- Status: **aprovado** pelo dono em 2026-12-04 ("Pode começar").
- Decisões do dono (2026-12-04): só os agentes de IA; pixel art 2D visto de cima; clicar abre um painel
  com detalhes, sem botões que mudam nada.

## Objetivo
Uma tela **IA → Escritório** em que cada agente de IA da empresa aparece num bonequinho de pixel, na
própria sala, fazendo o que está fazendo de verdade naquele momento. O gerente bate o olho e sabe quem está
trabalhando, quem está parado e por quê. Clicando no agente, vê as conversas dele, as últimas ações e os
números do dia.

## O que aparece

### O escritório
- Uma sala por agente, numa grade que cresce com o número de agentes (2 a 3 por linha no computador, 1 no
  celular). Placa na porta com o nome do agente.
- Bonequinho de pixel com animação conforme o estado:

  | Estado | Animação | De onde vem |
  |---|---|---|
  | **Pensando** | digitando no computador, balão "…" | `ai_agent_runs` com `status = 'running'` |
  | **Atendendo** | sentado, olhando a tela; contador de conversas na mesa | conversas abertas com `assignee_agent_id` |
  | **Passou para humano** | levanta e entrega uma pasta (alguns segundos) | `agent_cases` criado agora |
  | **Livre** | tomando café / se espreguiçando | nenhuma conversa aberta |
  | **Parado: orçamento** | sentado de braços cruzados, placa vermelha | `ai_alerts` / `budget_blocked` do mês |
  | **Parado: chave** | luz da sala apagada, placa "sem chave" | credencial de conversa com erro ou ausente |
  | **Pausado** | sala com a luz apagada, cadeira vazia | `ai_agents.status` pausado ou sem versão publicada |

- Na parede de cada sala: um quadro pequeno com os números de hoje (conversas, leads criados, passou para
  humano).
- Tudo em tempo real, pelos sinais que já existem (`ai_run`, `ai_alert`, `conversation`); a tela recarrega
  os dados pelo servidor, como as outras (ADR 0011). Nenhum sinal novo com conteúdo.

### O painel do agente (ao clicar)
Abre ao lado, só leitura:
- **Agora:** o estado em uma frase ("Respondendo Maria Souza há 12 s", "Parado: orçamento do mês acabou").
- **Conversas dele:** as abertas, com o nome do contato, a última mensagem (resumida) e o link para a
  conversa na Inbox.
- **Últimas ações:** criou o lead, atualizou o contato, buscou na base, passou para humano (com o motivo),
  resposta barrada pelos guardrails. Cada uma com a hora e o link para a execução.
- **Hoje:** conversas atendidas, respostas enviadas, leads criados, passagens para humano e custo (ou "não
  medido" no provedor personalizado).
- Links para a tela do agente e para as execuções dele.

## Como fica por dentro
- **Sem migration.** Tudo vem de tabelas que já existem (`ai_agents`, `ai_agent_runs`, `conversations`,
  `agent_cases`, `before_send_traces`, `llm_calls`, `ai_alerts`, `ai_budgets`). Execuções de teste
  (`is_test`) ficam de fora.
- **Serviço** `getAgentOffice(ctx)` e `getAgentOfficeDetail(ctx, agentId)` em `server/services/ai.ts`, por
  `withUser` (a RLS vale). Uma consulta agregada por agente, não uma por sala.
- **Permissão** `ai.runs.view` (gerente e admin), a mesma das Execuções. Entrada nova na navegação
  (`nav.ts`), no grupo Agente de IA.
- **Desenho próprio.** Os bonequinhos, móveis e salas são desenhados no código (matrizes de pixels
  pintadas num `<canvas>`), nas cores do tema do Vendzen. Nada de pacote de imagens de terceiros: o
  repositório é público e MIT. O visual de cada agente (cor do cabelo, roupa, planta na sala) sai do id
  dele, sempre o mesmo.
- **Leve.** Um `<canvas>` por sala, animação a ~8 quadros por segundo, para quando a aba fica escondida.
  Quem prefere menos movimento (`prefers-reduced-motion`) vê as poses paradas.
- **Acessível.** O canvas é decoração: cada sala é um botão com o nome e o estado em texto ("Assistente:
  pensando, 3 conversas"), e o painel é lido por leitor de tela. Passa no axe do E2E.

## Testes
- Unitários: a regra que decide o estado de cada agente (prioridade entre pausado, sem chave, orçamento,
  pensando, atendendo, livre).
- Banco: o serviço respeita a RLS (empresa B não vê agente da A; atendente não abre a tela).
- E2E: a tela abre para o gerente, mostra os agentes do seed com o estado certo, o painel abre com as
  conversas e passa no axe. Leitor recebe 403.

## Fora desta fase
- Atendentes humanos e automações no escritório.
- Botões de ação (pausar, assumir conversa) no painel.
- Escolher o visual do agente à mão, decorar a sala, sons.
- Histórico em "replay" do dia.

## Entregas
1. Regra de estado em `@vendzen/core` + testes.
2. Serviço e permissão + teste de banco.
3. Sprites e motor do canvas (`components/ai/office/`).
4. Tela `/ia/escritorio`, painel, navegação, tempo real.
5. E2E + roteiro manual em `docs/fases/fase-7-verificacao.md`.
6. CLAUDE.md (mapa e regras), ADR 0030 curta (escritório só leitura, sprites próprios, sem migration).
