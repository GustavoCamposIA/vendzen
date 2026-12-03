import { describe, expect, it } from "vitest";
import { lgpdCompleteSchema, lgpdDaysLeft, lgpdRequestSchema } from "./lgpd";

const CONTACT = "00000000-0000-4000-c000-0000000000a1";

describe("lgpd", () => {
  it("valida o pedido: tipo e canal conhecidos, descrição opcional vira null", () => {
    expect(lgpdRequestSchema.parse({ contact_id: CONTACT, kind: "apagar", description: "  " })).toEqual({
      contact_id: CONTACT,
      kind: "apagar",
      channel: "outro",
      description: null,
    });
    expect(lgpdRequestSchema.safeParse({ contact_id: CONTACT, kind: "vender" }).success).toBe(false);
    expect(lgpdRequestSchema.safeParse({ contact_id: CONTACT, kind: "exportar", channel: "pombo" }).success).toBe(false);
    expect(lgpdRequestSchema.safeParse({ contact_id: CONTACT, kind: "exportar", description: "x".repeat(2001) }).success).toBe(false);
  });

  it("concluir correção exige nota", () => {
    expect(lgpdCompleteSchema.safeParse({ note: "ok" }).success).toBe(false);
    expect(lgpdCompleteSchema.parse({ note: " E-mail corrigido " }).note).toBe("E-mail corrigido");
  });

  it("conta os dias até o prazo (negativo = atrasada)", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    expect(lgpdDaysLeft("2026-12-18T12:00:00Z", now)).toBe(15);
    expect(lgpdDaysLeft("2026-12-03T18:00:00Z", now)).toBe(1);
    expect(lgpdDaysLeft("2026-12-01T12:00:00Z", now)).toBe(-2);
  });
});
