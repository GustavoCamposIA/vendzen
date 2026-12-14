import { versionSkills, type SkillForPrompt, type TeamMate, type TransferRecord } from "@vendzen/core";
import type { Tx } from "./client";

/**
 * Equipe de agentes (Fase 11a, ADR 0038): o que o turno do worker e a aba Testar da tela
 * precisam ler do banco, iguais nos dois. As regras ficam em `@vendzen/core` (`transferGuard`).
 */

/** Colegas da versão que podem receber agora: ativos, publicados e sem o próprio agente. */
export async function loadAgentTeam(trx: Tx, org: string, agentId: string, ids: readonly string[]): Promise<TeamMate[]> {
  const wanted = ids.filter((id) => id !== agentId);
  if (wanted.length === 0) return [];
  return trx
    .selectFrom("ai_agents")
    .select(["id", "name", "description"])
    .where("organization_id", "=", org)
    .where("id", "in", wanted)
    .where("status", "=", "active")
    .where("published_version_id", "is not", null)
    .orderBy("name")
    .execute();
}

/**
 * Habilidades da versão (Fase 16, ADR 0047), na ordem da versão, só as ativas. Igual no turno, no
 * follow-up e no teste da tela; o bloco do prompt sai de `skillsPromptBlock`.
 */
export async function loadAgentSkills(trx: Tx, org: string, ids: readonly string[]): Promise<SkillForPrompt[]> {
  if (!ids.length) return [];
  const rows = await trx
    .selectFrom("ai_skills")
    .select(["id", "name", "instructions", "active"])
    .where("organization_id", "=", org)
    .where("id", "in", [...ids])
    .execute();
  return versionSkills(ids, rows).map((s) => ({ name: s.name, instructions: s.instructions }));
}

/** Passagens entre agentes da conversa nas últimas 24 h (o que o `transferGuard` confere). */
export async function recentTransfers(trx: Tx, org: string, conversationId: string): Promise<TransferRecord[]> {
  const rows = await trx
    .selectFrom("agent_transfers")
    .select(["from_agent_id", "to_agent_id", "created_at"])
    .where("organization_id", "=", org)
    .where("conversation_id", "=", conversationId)
    .where("created_at", ">", new Date(Date.now() - 24 * 3600_000))
    .orderBy("created_at", "desc")
    .execute();
  return rows.map((r) => ({ from: r.from_agent_id, to: r.to_agent_id, at: new Date(r.created_at) }));
}
