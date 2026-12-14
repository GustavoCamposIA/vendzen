import { describe, expect, it } from "vitest";
import { compactDiff, lineDiff, skillsPromptBlock, versionChanges, versionSkills, type VersionForDiff } from "./habilidades";
import { agentSystemPrompt } from "./modelos-agentes";

const base: VersionForDiff = {
  system_prompt: "a\nb\nc",
  model: "claude-sonnet-5-5",
  effort: "low",
  tools: ["salvar_lead"],
  guardrails: { allowed_domains: [] },
  knowledge_source_ids: [],
  booking_event_type_id: null,
  transfer_agent_ids: [],
  skill_ids: [],
};

describe("habilidades (Fase 16)", () => {
  it("bloco do prompt na ordem, depois da empresa e antes do follow-up", () => {
    expect(skillsPromptBlock([])).toBeNull();
    const block = skillsPromptBlock([
      { name: " Preço ", instructions: "Diga o preço." },
      { name: "Objeção", instructions: "Acolha." },
    ])!;
    expect(block).toContain("### Preço\nDiga o preço.\n\n### Objeção\nAcolha.");
    const parts = agentSystemPrompt({ agentName: "Bia", prompt: "Seja gentil.", healthRules: false, skills: [{ name: "Preço", instructions: "x" }] }, ["FOLLOW"]);
    expect(parts).toHaveLength(4);
    expect(parts[1]).toContain("Seja gentil.");
    expect(parts[2]).toContain("### Preço");
    expect(parts[3]).toBe("FOLLOW");
    expect(agentSystemPrompt({ agentName: "Bia", prompt: "p", healthRules: false })).toHaveLength(2);
  });

  it("habilidades da versão: ordem da versão, sem inativas e sem as apagadas", () => {
    const all = [
      { id: "1", active: true, name: "A" },
      { id: "2", active: false, name: "B" },
      { id: "3", active: true, name: "C" },
    ];
    expect(versionSkills(["3", "2", "9", "1"], all).map((s) => s.id)).toEqual(["3", "1"]);
  });

  it("bloco corta as últimas quando passa do limite", () => {
    const big = "x".repeat(15000);
    const block = skillsPromptBlock([
      { name: "A", instructions: big },
      { name: "B", instructions: big },
    ])!;
    expect(block).toContain("### A");
    expect(block).not.toContain("### B");
  });

  it("diferença linha a linha e recorte", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(d).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
    const long = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const c = compactDiff(lineDiff(long, long.replace("l10", "X")), 1);
    expect(c[0]).toEqual({ kind: "gap", count: 9 });
    expect(c.filter((l) => l.kind === "gap")).toHaveLength(2);
  });

  it("o que mudou entre versões", () => {
    expect(versionChanges(base, { ...base })).toEqual([]);
    const names = (id: string) => ({ s1: "Preço", t1: "Avaliação" })[id] ?? id;
    const out = versionChanges(base, { ...base, model: "claude-opus-5-5", skill_ids: ["s1"], booking_event_type_id: "t1", tools: ["salvar_lead", "lembrar"] }, names);
    expect(out.map((c) => c.field)).toEqual(["Modelo", "Ferramentas", "Agenda", "Habilidades"]);
    expect(out.find((c) => c.field === "Habilidades")).toEqual({ field: "Habilidades", before: "nenhum", after: "Preço" });
    // Ordem das ferramentas não conta; ordem das habilidades conta (é a ordem do prompt).
    expect(versionChanges({ ...base, tools: ["a", "b"] }, { ...base, tools: ["b", "a"] })).toEqual([]);
    expect(versionChanges({ ...base, skill_ids: ["a", "b"] }, { ...base, skill_ids: ["b", "a"] })).toHaveLength(1);
  });
});
