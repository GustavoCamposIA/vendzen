# ADR 0047 — Voltar versão do agente e habilidades reutilizáveis

Data: 2026-12-14 · Fase 16 · Status: aceita (roteiro aprovado em [02-roteiro.md](../02-roteiro.md))

## Contexto
Publicar já era "apontar o agente para uma versão" e dava para voltar para uma antiga, mas sem saber
quem trocou, quando, por quê e o que mudou entre as versões. E instruções comuns ("como falar de
preço", "objeções") eram copiadas no prompt de cada agente: mudar uma regra = editar e publicar todos.

## Decisão
- **Histórico de publicações** em `ai_agent_publications` (append-only, só gerente lê): nasce **por
  trigger** quando `ai_agents.published_version_id` muda, com versão nova e anterior, tipo
  (`voltar` quando o número da versão diminui), autor (`auth.uid()`/`actor_kind_now()`) e o motivo
  do GUC `app.publish_reason` (a tela pede, opcional). A migration cria uma linha de partida para os
  agentes que já estavam no ar.
- **Voltar** continua sendo publicar a versão antiga (a versão publicada é imutável). Novo: **copiar
  uma versão para o rascunho** (prompt, modelo, fontes, agenda, equipe, habilidades) para corrigir a
  partir dela; troca o rascunho que existir (a tela avisa).
- **O que mudou** entre uma versão e a anterior: campos em frases (`versionChanges`) e as instruções
  linha a linha (`lineDiff`/`compactDiff`, LCS), puro no core e só na tela.
- **Habilidades** (`ai_skills`, gerente): nome único por empresa, descrição, instruções (até 6000) e
  ativa/desativada. A versão guarda `skill_ids` (até 10, ordem = ordem no prompt; imutável depois de
  publicada; trigger confere empresa e repetição). Quem cria rascunho copia as habilidades junto com
  fontes, agenda e equipe.
- **Texto vivo**: editar a habilidade muda todos os agentes que a usam sem publicar de novo (como o
  conteúdo das fontes da base). Desativada sai do prompt; em uso por alguma versão **não se apaga**
  (trigger, hint `skill_in_use`).
- **Prompt**: `agentSystemPrompt` põe o bloco das habilidades (`skillsPromptBlock`, até 20 mil
  caracteres) depois das instruções da empresa e antes das regras do follow-up; lido por
  `loadAgentSkills` (`@vendzen/db`) no turno, no follow-up e no teste da tela.

## Consequências
- Uma versão antiga publicada de novo usa o texto **atual** das habilidades que ela lista.
- Habilidade com "versão" própria e biblioteca de habilidades entre empresas (agência) ficam fora.
