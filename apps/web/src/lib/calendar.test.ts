import { describe, expect, it } from "vitest";
import { addMonths, hourRange, isDateKey, layoutDay, minutesInZone, mondayOf, monthWeeks } from "./calendar";

describe("calendário da Agenda", () => {
  it("acha a segunda-feira e soma meses sem pular o fim do mês", () => {
    expect(mondayOf("2026-12-05")).toBe("2026-11-30");
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-05", 1)).toBe("2027-01-05");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("monta as semanas do mês de segunda a domingo", () => {
    const weeks = monthWeeks("2026-12-17");
    expect(weeks[0]![0]).toBe("2026-11-30");
    expect(weeks.at(-1)!.at(-1)).toBe("2027-01-03");
    expect(weeks).toHaveLength(5);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    // Fevereiro de 2027 começa numa segunda e cabe em 4 semanas.
    expect(monthWeeks("2027-02-10")).toHaveLength(4);
  });

  it("recusa data inválida no endereço", () => {
    expect(isDateKey("2026-12-05")).toBe(true);
    expect(isDateKey("2026-13-40")).toBe(false);
    expect(isDateKey("ontem")).toBe(false);
    expect(isDateKey(undefined)).toBe(false);
  });

  it("conta os minutos no fuso da organização", () => {
    expect(minutesInZone(new Date("2026-12-05T13:30:00Z"), "America/Sao_Paulo")).toBe(10 * 60 + 30);
    expect(minutesInZone(new Date("2026-12-05T03:05:00Z"), "UTC")).toBe(185);
  });

  it("abre as horas da grade para caber as reuniões", () => {
    expect(hourRange([])).toEqual([8, 18]);
    expect(hourRange([{ start: 7 * 60 + 30, end: 8 * 60 }, { start: 19 * 60, end: 20 * 60 + 10 }])).toEqual([7, 21]);
  });

  it("divide a largura só entre as reuniões que se cruzam", () => {
    const placed = layoutDay([
      { id: "a", start: 600, end: 660 },
      { id: "b", start: 630, end: 690 },
      { id: "c", start: 665, end: 700 },
      { id: "d", start: 800, end: 830 },
    ]);
    expect(placed.get("a")).toEqual({ lane: 0, lanes: 2 });
    expect(placed.get("b")).toEqual({ lane: 1, lanes: 2 });
    expect(placed.get("c")).toEqual({ lane: 0, lanes: 2 });
    expect(placed.get("d")).toEqual({ lane: 0, lanes: 1 });
  });
});
