/**
 * Versões do agente e habilidades reutilizáveis (Fase 16, ADR 0047). Regras puras: o bloco das
 * habilidades no prompt, o formulário da habilidade e a comparação entre duas versões.
 */
import { z } from "zod";

export const SKILL_LIMITS = { perAgent: 10, nameMax: 80, descriptionMax: 300, instructionsMax: 6000, promptMax: 20000 } as const;

export const aiSkillSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome à habilidade.").max(SKILL_LIMITS.nameMax),
  description: z.string().trim().max(SKILL_LIMITS.descriptionMax).default(""),
  instructions: z.string().trim().min(1, "Escreva as instruções da habilidade.").max(SKILL_LIMITS.instructionsMax),
  active: z.boolean().default(true),
});

export const agentSkillsSchema = z.object({
  skill_ids: z.array(z.string()).max(SKILL_LIMITS.perAgent, `Até ${SKILL_LIMITS.perAgent} habilidades por agente.`).default([]),
});

export const publishReasonSchema = z.string().trim().max(300).default("");

export type SkillForPrompt = { name: string; instructions: string };

/**
 * Bloco das habilidades, depois das instruções da empresa. Ordem da versão; vazio = sem bloco.
 * O texto passa do limite? Corta as últimas (o prompt da empresa vale mais).
 */
export function skillsPromptBlock(skills: readonly SkillForPrompt[]): string | null {
  if (!skills.length) return null;
  const parts: string[] = [];
  let size = 0;
  for (const s of skills) {
    const block = `### ${s.name.trim()}\n${s.instructions.trim()}`;
    if (size + block.length > SKILL_LIMITS.promptMax) break;
    parts.push(block);
    size += block.length;
  }
  if (!parts.length) return null;
  return `Habilidades do agente (use quando a situação pedir; as instruções da empresa acima valem mais):\n\n${parts.join("\n\n")}`;
}

/** Ordena as habilidades na ordem da versão e descarta as inativas ou que sumiram. */
export function versionSkills<T extends { id: string; active: boolean }>(ids: readonly string[], all: readonly T[]): T[] {
  const byId = new Map(all.map((s) => [s.id, s]));
  return ids.map((id) => byId.get(id)).filter((s): s is T => !!s && s.active);
}

// ============================================================================
// Comparar versões
// ============================================================================

export type DiffLine = { kind: "same" | "add" | "del"; text: string };

/** Diferença linha a linha (LCS). Textos grandes demais: só "tirou tudo / pôs tudo". */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  if (a.length * b.length > 1_000_000) {
    return [...a.map((text) => ({ kind: "del" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i++]! });
    } else {
      out.push({ kind: "add", text: b[j++]! });
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++]! });
  while (j < n) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** Recorta as linhas iguais longe das mudanças (mantém `context` em volta). */
export function compactDiff(lines: DiffLine[], context = 2): Array<DiffLine | { kind: "gap"; count: number }> {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, idx) => {
    if (l.kind === "same") return;
    for (let k = Math.max(0, idx - context); k <= Math.min(lines.length - 1, idx + context); k++) keep[k] = true;
  });
  const out: Array<DiffLine | { kind: "gap"; count: number }> = [];
  let gap = 0;
  lines.forEach((l, idx) => {
    if (keep[idx]) {
      if (gap) out.push({ kind: "gap", count: gap });
      gap = 0;
      out.push(l);
    } else gap++;
  });
  if (gap) out.push({ kind: "gap", count: gap });
  return out;
}

export type VersionForDiff = {
  system_prompt: string;
  model: string;
  effort: string;
  tools: readonly string[];
  guardrails: unknown;
  knowledge_source_ids: readonly string[];
  booking_event_type_id: string | null;
  transfer_agent_ids: readonly string[];
  skill_ids: readonly string[];
};

export type VersionChange = { field: string; before: string; after: string };

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * O que mudou de `before` para `after`, em frases curtas (fora o prompt, que vai em `lineDiff`).
 * `names` traduz ids (fontes, agentes, habilidades, tipo de reunião) para nomes.
 */
export function versionChanges(before: VersionForDiff, after: VersionForDiff, names: (id: string) => string = (id) => id): VersionChange[] {
  const out: VersionChange[] = [];
  const list = (ids: readonly string[]) => (ids.length ? ids.map(names).join(", ") : "nenhum");
  if (before.model !== after.model) out.push({ field: "Modelo", before: before.model, after: after.model });
  if (before.effort !== after.effort) out.push({ field: "Esforço", before: before.effort, after: after.effort });
  if (!sameSet(before.tools, after.tools)) out.push({ field: "Ferramentas", before: before.tools.join(", ") || "nenhuma", after: after.tools.join(", ") || "nenhuma" });
  if (JSON.stringify(before.guardrails ?? {}) !== JSON.stringify(after.guardrails ?? {})) out.push({ field: "Regras de envio", before: "antes", after: "mudaram" });
  if (!sameSet(before.knowledge_source_ids, after.knowledge_source_ids))
    out.push({ field: "Fontes da base", before: list(before.knowledge_source_ids), after: list(after.knowledge_source_ids) });
  if (before.booking_event_type_id !== after.booking_event_type_id)
    out.push({
      field: "Agenda",
      before: before.booking_event_type_id ? names(before.booking_event_type_id) : "não marca",
      after: after.booking_event_type_id ? names(after.booking_event_type_id) : "não marca",
    });
  if (!sameSet(before.transfer_agent_ids, after.transfer_agent_ids))
    out.push({ field: "Equipe", before: list(before.transfer_agent_ids), after: list(after.transfer_agent_ids) });
  if (before.skill_ids.join() !== after.skill_ids.join()) out.push({ field: "Habilidades", before: list(before.skill_ids), after: list(after.skill_ids) });
  return out;
}

export const PUBLICATION_KIND_LABELS: Record<"publicar" | "voltar", string> = { publicar: "Publicou", voltar: "Voltou para" };
