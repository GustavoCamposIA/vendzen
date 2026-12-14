# Fase 16 — Voltar versão e habilidades (plano)

Status: **entregue** em 2026-12-14, sem aprovação por fase ([roteiro aprovado](../02-roteiro.md)).
Decisão: [ADR 0047](../adr/0047-versoes-habilidades.md). Roteiro: [fase-16-verificacao.md](fase-16-verificacao.md).

## Entregas
1. **Banco** — migration `20261227000100_versoes_habilidades.sql`: `ai_skills` (RLS gerente, nome
   único, auditoria, não apaga em uso), `ai_agent_versions.skill_ids` (imutável publicada, trigger de
   empresa), `ai_agent_publications` (append-only, por trigger, motivo pelo GUC). Seed com habilidades
   nos dois tenants (o histórico nasce dos updates de publicação do seed).
2. **Core** — `habilidades.ts`: schemas, `skillsPromptBlock`, `versionSkills`, `lineDiff`,
   `compactDiff`, `versionChanges`; `agentSystemPrompt` com `skills`.
3. **DB** — `loadAgentSkills` (turno, follow-up e teste da tela).
4. **Web** — `/ia/habilidades` (criar, editar, desativar, apagar se ninguém usa, quem usa); no agente,
   aba **Habilidades** (rascunho) e aba **Versões** com histórico, "O que mudou", "Voltar para esta"
   com motivo e "Copiar para o rascunho".
5. **Worker** — turno e follow-up com as habilidades da versão no prompt.

## Testes
- Core: `habilidades.test.ts`. Banco: `versoes-habilidades.test.ts` + isolamento. E2E: `habilidades.spec.ts`.
