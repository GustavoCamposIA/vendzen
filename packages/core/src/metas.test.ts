import { describe, expect, it } from "vitest";
import { EMPTY_STATS, goalInputSchema, goalProgress, goalTargetFromInput, monthElapsed, performanceCsv, sumStats } from "./metas";

describe("metas (Fase 15)", () => {
  it("parte do mês que passou", () => {
    expect(monthElapsed("2026-11", "2026-12-14")).toBe(1);
    expect(monthElapsed("2027-01", "2026-12-14")).toBe(0);
    expect(monthElapsed("2026-12", "2026-12-01")).toBeCloseTo(0.5 / 31);
    expect(monthElapsed("2026-12", "2026-12-31")).toBeCloseTo(30.5 / 31);
    expect(monthElapsed("2026-02", "2026-02-14")).toBeCloseTo(13.5 / 28);
  });

  it("progresso contra o ritmo", () => {
    expect(goalProgress(10, 10, 0.3)).toMatchObject({ percent: 100, state: "batida" });
    expect(goalProgress(5, 10, 0.5)).toMatchObject({ percent: 50, expected: 5, state: "no_ritmo" });
    expect(goalProgress(46, 100, 0.5).state).toBe("no_ritmo"); // 10% de folga
    expect(goalProgress(40, 100, 0.5).state).toBe("atras");
    expect(goalProgress(99, 100, 1).state).toBe("nao_bateu");
    expect(goalProgress(150, 100, 0.2).percent).toBe(150);
  });

  it("alvo do formulário: reais ou inteiro", () => {
    expect(goalTargetFromInput("vendas_valor", "50.000,00")).toBe(5_000_000);
    expect(goalTargetFromInput("vendas_valor", "0")).toBeNull();
    expect(goalTargetFromInput("reunioes", "30")).toBe(30);
    expect(goalTargetFromInput("reunioes", "1.200")).toBe(1200);
    expect(goalTargetFromInput("reunioes", "2,5")).toBeNull();
    expect(goalTargetFromInput("reunioes", "0")).toBeNull();
    expect(goalTargetFromInput("tarefas", "")).toBeNull();
  });

  it("schema do formulário", () => {
    expect(goalInputSchema.parse({ period: "2026-12", metric: "vendas_qtd", user_id: "", target: "8" })).toEqual({
      period: "2026-12",
      metric: "vendas_qtd",
      user_id: null,
      target: 8,
    });
    expect(goalInputSchema.safeParse({ period: "2026-13", metric: "vendas_qtd", target: "8" }).success).toBe(false);
    expect(goalInputSchema.safeParse({ period: "2026-12", metric: "lucro", target: "8" }).success).toBe(false);
    const bad = goalInputSchema.safeParse({ period: "2026-12", metric: "vendas_valor", target: "abc" });
    expect(bad.success).toBe(false);
  });

  it("soma e CSV", () => {
    const a = { ...EMPTY_STATS, vendas_valor: 12345, reunioes: 2 };
    const b = { ...EMPTY_STATS, vendas_valor: 100, tarefas: 3 };
    expect(sumStats([a, b])).toMatchObject({ vendas_valor: 12445, reunioes: 2, tarefas: 3 });
    const csv = performanceCsv([{ name: 'Ana; "Vendas"', stats: a }]);
    expect(csv.startsWith("﻿Pessoa;Vendas (R$)")).toBe(true);
    expect(csv).toContain('"Ana; ""Vendas""";123,45;0;0,00;2;0;0');
  });
});
