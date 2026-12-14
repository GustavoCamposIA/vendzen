# ADR 0046 — Metas da equipe e desempenho

Data: 2026-12-14 · Fase 15 · Status: aceita (roteiro aprovado em [02-roteiro.md](../02-roteiro.md))

## Contexto
O gerente acompanha a equipe olhando o funil e a inbox. Faltam metas do mês e os números por pessoa num
lugar só, além de um arquivo para levar para a planilha.

## Decisão
- **Metas** em `team_goals`: mês (`AAAA-MM`), métrica e alvo, da equipe toda (`user_id` nulo) ou de
  uma pessoa (membro ativo que não é leitor, pelo trigger `assert_owner_is_member`). Uma por
  métrica/pessoa/mês (índice único). Só o gerente grava (`goals.manage`); todos leem as da equipe,
  cada um lê as próprias, o gerente lê todas (RLS).
- **Métricas fixas** (`GOAL_METRICS` em `metas.ts` do core), cada uma com uma regra de quem recebe o
  crédito: vendas pelo responsável do lead (`won_at`), propostas aceitas por quem criou (`decided_at`),
  reuniões não canceladas por quem atende (`created_at`), conversas em que a pessoa mandou mensagem e
  tarefas concluídas por quem concluiu. O total da equipe soma o que ficou sem pessoa (lead ganho sem
  responsável, reunião marcada pela IA sem anfitrião).
- **Nada novo para gravar**: os números são somas das tabelas que já existem, com `organization_id`
  explícito e papel de serviço (só números, sem contato), como os Resultados da Fase 12. Mês no fuso
  da empresa (`periodRange`).
- **Ritmo** puro no core (`monthElapsed`, `goalProgress`): esperado = alvo × parte do mês que passou;
  abaixo de 90% do esperado = "abaixo do ritmo"; mês fechado sem bater = "não bateu".
- **Telas**: `/analise/desempenho` (`reports.view`, gerente) com as metas, a tabela por pessoa, "Copiar
  do mês anterior" e o CSV (`;` e vírgula decimal, BOM para o Excel). No Início, o cartão "Metas do
  mês" mostra a meta da pessoa e as da equipe (sem as dos colegas).

## Consequências
- Ranking público entre colegas, comissão e meta por setor ficam fora.
- Mudar quem recebe o crédito de uma métrica muda os números de meses passados (não há retrato).
