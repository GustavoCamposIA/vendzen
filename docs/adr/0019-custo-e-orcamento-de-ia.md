# ADR 0019 — Custo de IA em micro-dólares e orçamento mensal por organização

- Status: aceito (2026-12-03), Fase 4a.

## Contexto
A spec pede teto de gasto por organização, com aviso, e o critério do MVP diz que estourar o orçamento interrompe as respostas. O provedor cobra em dólar por milhão de tokens, e uma resposta custa frações de centavo (cerca de US$ 0,01 no Sonnet 5.5). A regra do projeto é dinheiro sem float.

## Decisão
1. **Custo de cada chamada em `llm_calls.cost_usd_micros bigint`** (milionésimos de dólar), arredondado para cima. Fórmula: `Σ tokens × preço por milhão ÷ 1.000.000`, somando entrada, saída, cache lido e cache gravado.
2. **Preços em `ai_pricing`** (provider, modelo, os quatro preços em micro-dólares por milhão, `effective_from`). A tabela é da plataforma, editável pelo platform admin, porque o preço muda. Valores iniciais em 2026-12-03:

   | Modelo | Entrada | Saída | Cache lido | Cache gravado (5 min) |
   |---|---|---|---|---|
   | `claude-sonnet-5-5` | US$ 2 | US$ 10 | US$ 0,10 | US$ 2,50 |
   | `claude-opus-5-5` | US$ 4 | US$ 20 | US$ 0,20 | US$ 5 |
   | `claude-haiku-5-5` | US$ 0,10 | US$ 0,50 | US$ 0,01 | US$ 0,125 |

   O preço do Haiku vale para prompts de até 100 mil tokens, e o cache dele foi estimado em 10% / 125% da entrada. Conferir no painel do provedor antes de usar.
3. **Teto mensal** em `ai_budgets.monthly_limit_cents` + `currency = 'USD'` (o provedor cobra em dólar). Também guarda `alert_percent` (padrão 80) e `hard_stop` (padrão ligado). Sem linha = sem teto. O mês é o do fuso da organização.
4. **Antes de cada turno**: gasto do mês (soma de `llm_calls`) ≥ teto → o turno não chama o modelo, a execução fica `budget_blocked` e a conversa vai para humano.
   - Ao cruzar o aviso e ao estourar, nasce um `ai_alerts` (um de cada por mês), mostrado como faixa no topo do app para gerente e admin.
   - Um turno em andamento pode passar um pouco do teto (no máximo o custo de um turno); é aceito e documentado.
5. **Chamada de teste** (aba Testar do agente) também conta no orçamento e fica marcada `is_test`.

## Consequências
- O gasto é exato por chamada e por execução, e aparece em Uso e orçamento e no trace.
- Preço errado em `ai_pricing` dá custo errado. Por isso a tabela é editável e o roteiro manual compara com o painel do provedor.
- A conversão para real fica para a exibição, quando houver billing.
