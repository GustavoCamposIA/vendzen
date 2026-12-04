import { describe, expect, it } from "vitest";
import { OFFICE_ERROR_SHOW_MS, OFFICE_HANDOFF_SHOW_MS, OFFICE_THINKING_STALE_MS, officeLook, officeState, officeStateSentence, type OfficeInput } from "./index";

const now = new Date("2026-12-04T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const base: OfficeInput = {
  agentStatus: "active",
  published: true,
  credential: "valid",
  budgetBlocked: false,
  runningSince: null,
  lastRun: null,
  openConversations: 0,
  now,
};
const state = (patch: Partial<OfficeInput>) => officeState({ ...base, ...patch }).state;

describe("escritório dos agentes (ADR 0030)", () => {
  it("o que impede o agente de trabalhar vem antes do que ele está fazendo", () => {
    const busy = { runningSince: ago(1000), openConversations: 3 };
    expect(state({ ...busy, agentStatus: "paused" })).toBe("paused");
    expect(state({ ...busy, published: false })).toBe("draft");
    expect(state({ ...busy, credential: null })).toBe("no_key");
    expect(state({ ...busy, credential: "invalid" })).toBe("no_key");
    expect(state({ ...busy, budgetBlocked: true })).toBe("budget");
    // Chave ainda sendo conferida não para o agente.
    expect(state({ ...busy, credential: "unchecked" })).toBe("thinking");
  });

  it("pensando enquanto a execução roda; presa há muito tempo não conta", () => {
    const v = officeState({ ...base, runningSince: ago(10_000) });
    expect(v.state).toBe("thinking");
    expect(v.until).toEqual(new Date(ago(10_000).getTime() + OFFICE_THINKING_STALE_MS));
    expect(state({ runningSince: ago(OFFICE_THINKING_STALE_MS + 1), openConversations: 2 })).toBe("attending");
  });

  it("passou para humano e com problema aparecem por um tempo e somem", () => {
    const handoff = officeState({ ...base, lastRun: { status: "handoff", finishedAt: ago(5_000) }, openConversations: 1 });
    expect(handoff.state).toBe("handoff");
    expect(handoff.until).toEqual(new Date(ago(5_000).getTime() + OFFICE_HANDOFF_SHOW_MS));
    expect(state({ lastRun: { status: "handoff", finishedAt: ago(OFFICE_HANDOFF_SHOW_MS + 1) }, openConversations: 1 })).toBe("attending");
    expect(state({ lastRun: { status: "failed", finishedAt: ago(60_000) } })).toBe("error");
    expect(state({ lastRun: { status: "failed", finishedAt: ago(OFFICE_ERROR_SHOW_MS + 1) } })).toBe("idle");
    expect(state({ lastRun: { status: "replied", finishedAt: ago(1000) } })).toBe("idle");
  });

  it("atendendo com conversa aberta; livre sem nenhuma", () => {
    expect(officeState({ ...base, openConversations: 2 })).toEqual({ state: "attending", until: null });
    expect(officeState(base)).toEqual({ state: "idle", until: null });
    expect(officeStateSentence("attending", 1)).toBe("Atendendo 1 conversa.");
    expect(officeStateSentence("attending", 3)).toBe("Atendendo 3 conversas.");
  });

  it("o visual do bonequinho é sempre o mesmo para o mesmo agente", () => {
    const a = officeLook("00000000-0000-4000-f500-0000000000a1");
    expect(officeLook("00000000-0000-4000-f500-0000000000a1")).toEqual(a);
    expect(a.hair).toBeLessThan(6);
    expect(a.skin).toBeLessThan(4);
  });
});
