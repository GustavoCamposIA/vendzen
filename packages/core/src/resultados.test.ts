import { describe, expect, it } from "vitest";
import {
  delta,
  EMPTY_RESULTS,
  formatDurationShort,
  formatPercent,
  periodLabel,
  previousPeriod,
  rate,
  recentPeriods,
  resultsHighlights,
  resultsRates,
} from "./resultados";

describe("resultados da clínica (Fase 12d)", () => {
  it("taxa sem base é null e nunca passa de 0..1", () => {
    expect(rate(1, 0)).toBeNull();
    expect(rate(3, 4)).toBe(0.75);
    expect(rate(5, 4)).toBe(1);
  });

  it("calcula comparecimento, confirmação e resolução da IA", () => {
    const r = resultsRates({
      ...EMPTY_RESULTS,
      attended: 8,
      noShows: 2,
      bookingsInPeriod: 12,
      cancelled: 2,
      confirmed: 5,
      aiConversations: 10,
      handoffs: 3,
      followupsStarted: 4,
      followupsReplied: 1,
      bookingsCreated: 10,
      bookingsByAi: 7,
    });
    expect(r.attendance).toBe(0.8);
    expect(r.confirmation).toBe(0.5);
    expect(r.aiResolution).toBe(0.7);
    expect(r.followupReply).toBe(0.25);
    expect(r.aiBookingShare).toBe(0.7);
    expect(resultsRates(EMPTY_RESULTS).attendance).toBeNull();
  });

  it("variação contra o mês anterior", () => {
    expect(delta(12, 10)).toEqual({ diff: 2, relative: 0.2 });
    expect(delta(3, 0)).toEqual({ diff: 3, relative: null });
    expect(delta(null, 3)).toBeNull();
  });

  it("formata porcentagem e duração", () => {
    expect(formatPercent(null)).toBe("—");
    expect(formatPercent(0.456)).toBe("46%");
    expect(formatDurationShort(null)).toBe("—");
    expect(formatDurationShort(42)).toBe("42 s");
    expect(formatDurationShort(12 * 60)).toBe("12 min");
    expect(formatDurationShort(3 * 3600 + 20 * 60)).toBe("3 h 20 min");
    expect(formatDurationShort(2 * 3600)).toBe("2 h");
  });

  it("meses: anterior, rótulo e lista", () => {
    expect(previousPeriod("2026-01")).toBe("2025-12");
    expect(previousPeriod("2026-12")).toBe("2026-11");
    expect(periodLabel("2026-12")).toBe("dezembro de 2026");
    expect(recentPeriods("2026-02", 3)).toEqual(["2026-02", "2026-01", "2025-12"]);
  });

  it("destaques só com números (sem nome de contato)", () => {
    const cur = { ...EMPTY_RESULTS, bookingsCreated: 20, bookingsByAi: 12, attended: 9, noShows: 1, recovered: 2, firstResponseMedianSec: 40 };
    const prev = { ...EMPTY_RESULTS, bookingsCreated: 16 };
    const lines = resultsHighlights(cur, prev);
    expect(lines).toContain("20 consultas marcadas, 12 delas pela IA.");
    expect(lines).toContain("Comparecimento de 90% (9 vieram, 1 faltaram).");
    expect(lines).toContain("2 consultas recuperadas de quem tinha faltado ou desmarcado.");
    expect(lines).toContain("Alta de 25% nas consultas marcadas em relação ao mês anterior.");
    expect(resultsHighlights(EMPTY_RESULTS, EMPTY_RESULTS)).toEqual([]);
  });
});

describe("textos do relatório", () => {
  it("singular, plural e título do mês", async () => {
    const { periodTitle } = await import("./resultados");
    expect(periodTitle("2026-12")).toBe("Dezembro de 2026");
    expect(resultsHighlights({ ...EMPTY_RESULTS, bookingsCreated: 1 }, null)).toEqual(["1 consulta marcada."]);
    expect(resultsHighlights({ ...EMPTY_RESULTS, bookingsCreated: 3, bookingsByAi: 3 }, null)[0]).toBe("3 consultas marcadas, todas pela IA.");
  });
});
