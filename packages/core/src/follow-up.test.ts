import { describe, expect, it } from "vitest";
import { followupDueAt, followupFlowSchema, followupStopReason, typicalReplyHour } from "./follow-up";

const TZ = "America/Sao_Paulo";
const ID = "00000000-0000-4000-f500-0000000000a1";
const STAGE = "00000000-0000-4000-d100-0000000000a1";

describe("validação do fluxo", () => {
  const base = { name: "Proposta enviada", entry_kind: "silencio" as const, entry_params: { hours: 48 }, steps: [{ mode: "texto" as const, wait_hours: 0, text: "Oi {{contato.primeiro_nome}}, ficou alguma dúvida?" }] };

  it("aceita um fluxo simples e completa os padrões", () => {
    const f = followupFlowSchema.parse(base);
    expect(f.entry_params).toEqual({ hours: 48, agent_id: null, pipeline_id: null, stage_id: null });
    expect(f.end_action).toEqual({ type: "nada" });
    expect(f.smart_time).toBe(false);
  });

  it("confere os parâmetros de cada tipo de entrada", () => {
    expect(followupFlowSchema.safeParse({ ...base, entry_params: {} }).success).toBe(false);
    expect(followupFlowSchema.safeParse({ ...base, entry_kind: "etapa", entry_params: {} }).success).toBe(false);
    const etapa = followupFlowSchema.parse({ ...base, entry_kind: "etapa", entry_params: { stage_id: STAGE } });
    expect(etapa.entry_params).toEqual({ stage_id: STAGE, stop_on_leave: true });
    expect(followupFlowSchema.parse({ ...base, entry_kind: "manual", entry_params: { lixo: 1 } }).entry_params).toEqual({});
  });

  it("limita a 5 passos, exige espera do 2º em diante e recusa variável desconhecida", () => {
    const step = base.steps[0]!;
    expect(followupFlowSchema.safeParse({ ...base, steps: Array(6).fill({ ...step, wait_hours: 24 }) }).success).toBe(false);
    const r = followupFlowSchema.safeParse({ ...base, steps: [step, { ...step, wait_hours: 0 }] });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join("."))).toEqual(["steps.1.wait_hours"]);
    expect(followupFlowSchema.safeParse({ ...base, steps: [{ ...step, text: "Oi {{cliente}}" }] }).success).toBe(false);
  });

  it("passo da IA exige agente e instrução", () => {
    expect(followupFlowSchema.safeParse({ ...base, steps: [{ mode: "ia", wait_hours: 24, agent_id: ID, instruction: "Retome com leveza." }] }).success).toBe(true);
    expect(followupFlowSchema.safeParse({ ...base, steps: [{ mode: "ia", wait_hours: 24, agent_id: ID, instruction: " " }] }).success).toBe(false);
  });
});

describe("data do próximo passo", () => {
  // 2026-12-07 é segunda; 13:00 UTC = 10:00 em São Paulo.
  const from = new Date("2026-12-07T13:00:00Z");

  it("soma a espera", () => {
    expect(followupDueAt(from, 24, { timeZone: TZ })).toEqual(new Date("2026-12-08T13:00:00Z"));
  });

  it("horário inteligente adia até a hora em que o contato responde (no máximo um dia)", () => {
    expect(followupDueAt(from, 24, { timeZone: TZ, replyHour: 19 })).toEqual(new Date("2026-12-08T22:00:00Z"));
    expect(followupDueAt(from, 24, { timeZone: TZ, replyHour: 8 })).toEqual(new Date("2026-12-09T11:00:00Z"));
  });

  it("fora da janela de envio vai para a próxima abertura", () => {
    const window = { start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5] };
    // Sexta 20:00 local + 0 h → segunda 09:00.
    expect(followupDueAt(new Date("2026-12-11T23:00:00Z"), 0, { timeZone: TZ, window })).toEqual(new Date("2026-12-14T12:00:00Z"));
    expect(followupDueAt(from, 1, { timeZone: TZ, window })).toEqual(new Date("2026-12-07T14:00:00Z"));
  });

  it("acha a hora em que o contato costuma responder", () => {
    const at = (iso: string) => new Date(iso);
    expect(typicalReplyHour([at("2026-12-01T22:10:00Z"), at("2026-12-02T22:40:00Z")], TZ)).toBeNull();
    expect(typicalReplyHour([at("2026-12-01T22:10:00Z"), at("2026-12-02T22:40:00Z"), at("2026-12-03T13:00:00Z")], TZ)).toBe(19);
    expect(typicalReplyHour([at("2026-12-01T22:10:00Z"), at("2026-12-02T13:40:00Z"), at("2026-12-03T15:00:00Z")], TZ)).toBeNull();
  });
});

describe("quando para", () => {
  const ok = { flowActive: true, contact: { anonymized: false, blocked: false, forceHuman: false }, optedOut: false, leadStatus: "open" as const, aiStep: false };

  it("segue quando está tudo certo", () => {
    expect(followupStopReason(ok)).toBeNull();
    expect(followupStopReason({ ...ok, leadStatus: null })).toBeNull();
  });

  it("para pelo fluxo, contato, STOP e lead", () => {
    expect(followupStopReason({ ...ok, flowActive: false })).toMatch(/pausado/);
    expect(followupStopReason({ ...ok, contact: { ...ok.contact, blocked: true } })).toMatch(/bloqueado/);
    expect(followupStopReason({ ...ok, optedOut: true })).toMatch(/STOP/);
    expect(followupStopReason({ ...ok, leadStatus: "won" })).toMatch(/ganho/);
    expect(followupStopReason({ ...ok, leadStatus: "lost" })).toMatch(/perdido/);
  });

  it("só humano para só o passo da IA", () => {
    const human = { ...ok, contact: { ...ok.contact, forceHuman: true } };
    expect(followupStopReason(human)).toBeNull();
    expect(followupStopReason({ ...human, aiStep: true })).toMatch(/só por humanos/);
  });
});
