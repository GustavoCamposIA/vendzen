import { describe, expect, it } from "vitest";
import {
  MAX_TRANSFERS_PER_DAY,
  TRANSFER_LOOP_REASON,
  agentTeamSchema,
  arrivalContext,
  findTeamMate,
  teamToolDefinition,
  transferGuard,
  type TransferRecord,
} from "./equipe";
import { buildTurnContext, enabledTools, parseToolInput } from "./ia";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const now = new Date("2026-12-10T15:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

describe("transferGuard", () => {
  it("deixa passar quando não houve passagem", () => {
    expect(transferGuard([], { from: A, to: B, now })).toEqual({ ok: true });
  });

  it("para na terceira passagem em 24 h", () => {
    const recent: TransferRecord[] = [
      { from: A, to: B, at: minutesAgo(300) },
      { from: B, to: C, at: minutesAgo(200) },
    ];
    expect(transferGuard(recent, { from: C, to: A, now })).toEqual({ ok: true });
    const full = [...recent, { from: C, to: A, at: minutesAgo(100) }];
    expect(full).toHaveLength(MAX_TRANSFERS_PER_DAY);
    expect(transferGuard(full, { from: A, to: B, now })).toEqual({ ok: false, reason: TRANSFER_LOOP_REASON });
  });

  it("passagens com mais de 24 h não contam", () => {
    const old: TransferRecord[] = [
      { from: A, to: B, at: minutesAgo(25 * 60) },
      { from: B, to: C, at: minutesAgo(26 * 60) },
      { from: C, to: A, at: minutesAgo(27 * 60) },
    ];
    expect(transferGuard(old, { from: A, to: B, now })).toEqual({ ok: true });
  });

  it("não devolve em 30 min para quem passou adiante (pingue-pongue)", () => {
    const recent: TransferRecord[] = [{ from: A, to: B, at: minutesAgo(10) }];
    expect(transferGuard(recent, { from: B, to: A, now })).toEqual({ ok: false, reason: TRANSFER_LOOP_REASON });
    expect(transferGuard(recent, { from: B, to: C, now })).toEqual({ ok: true });
    const later: TransferRecord[] = [{ from: A, to: B, at: minutesAgo(45) }];
    expect(transferGuard(later, { from: B, to: A, now })).toEqual({ ok: true });
  });
});

describe("colegas", () => {
  const team = [
    { id: B, name: "Financeiro da clínica", description: "Boleto e parcelamento." },
    { id: C, name: "Locação", description: "" },
  ];

  it("acha o colega pelo nome sem diferença de maiúscula e acento", () => {
    expect(findTeamMate(team, "financeiro da CLÍNICA")?.id).toBe(B);
    expect(findTeamMate(team, "  locacao ")?.id).toBe(C);
    expect(findTeamMate(team, "Vendas")).toBeNull();
  });

  it("a ferramenta leva os nomes num enum e o que cada um atende", () => {
    const def = teamToolDefinition(team);
    expect(def.name).toBe("transferir_para_agente");
    expect(def.inputSchema.properties.agente.enum).toEqual(["Financeiro da clínica", "Locação"]);
    expect(def.description).toContain("- Financeiro da clínica: Boleto e parcelamento.");
    expect(def.description).toContain("- Locação: sem descrição");
  });

  it("a entrada da ferramenta exige colega e motivo", () => {
    expect(parseToolInput("transferir_para_agente", { agente: "Locação", motivo: "Aluguel", resumo: "" }).ok).toBe(true);
    expect(parseToolInput("transferir_para_agente", { agente: "", motivo: "x", resumo: "" }).ok).toBe(false);
    expect(parseToolInput("transferir_para_agente", { agente: "Locação", motivo: " ", resumo: "" }).ok).toBe(false);
  });

  it("a ferramenta só entra com colegas", () => {
    expect(enabledTools([], {})).not.toContain("transferir_para_agente");
    expect(enabledTools([], { team: true })).toContain("transferir_para_agente");
    // Ordem estável: logo antes de transferir_para_humano.
    expect(enabledTools([], { team: true }).slice(-2)).toEqual(["transferir_para_agente", "transferir_para_humano"]);
  });

  it("o formulário aceita um id, vários ou nenhum", () => {
    expect(agentTeamSchema.parse({ transfer_agent_ids: B }).transfer_agent_ids).toEqual([B]);
    expect(agentTeamSchema.parse({ transfer_agent_ids: [B, C] }).transfer_agent_ids).toEqual([B, C]);
    expect(agentTeamSchema.parse({}).transfer_agent_ids).toEqual([]);
    expect(agentTeamSchema.safeParse({ transfer_agent_ids: ["x"] }).success).toBe(false);
  });
});

describe("chegada da conversa", () => {
  it("quem nunca falou com o cliente se apresenta", () => {
    const text = arrivalContext({ fromName: "Júlia", reason: "Boleto", summary: "Quer a 2ª via.", firstTime: true });
    expect(text).toContain("Você acabou de receber esta conversa de Júlia");
    expect(text).toContain("Resumo de Júlia: Quer a 2ª via.");
    expect(text).toContain("apresente-se em uma frase");
  });

  it("quem já falou só continua", () => {
    const text = arrivalContext({ fromName: "Júlia", reason: "Boleto", summary: "", firstTime: false });
    expect(text).not.toContain("Resumo");
    expect(text).toContain("Você já falou com este cliente");
  });

  it("entra no contexto do turno", () => {
    const ctx = buildTurnContext({
      now,
      timeZone: "America/Sao_Paulo",
      contact: { name: "Ana", email: null, customFields: {} },
      customFieldDefs: [],
      lead: null,
      pipelines: [],
      enabledTools: [],
      arrival: { fromName: "Júlia", reason: "Boleto", summary: "", firstTime: true },
    });
    expect(ctx).toContain("Você acabou de receber esta conversa de Júlia");
  });
});
