import { describe, expect, it } from "vitest";
import { campaignCodesInText, campaignMetrics, campaignSchema, campaignWhatsappText, normalizeCampaignCode } from "./campanhas";

describe("campanhas (Fase 12e)", () => {
  it("normaliza o código como o banco aceita", () => {
    expect(normalizeCampaignCode("#Botox Dezembro")).toBe("botox-dezembro");
    expect(normalizeCampaignCode("  Harmonização  Facial! ")).toBe("harmonizacao-facial");
    expect(normalizeCampaignCode("a".repeat(40))).toHaveLength(30);
  });

  it("valida o formulário (dinheiro em centavos, datas, utm em minúsculas)", () => {
    const ok = campaignSchema.parse({ name: " Botox ", code: "#Botox-Dez", channel: "meta", utm_campaign: "Botox_DEZ", spend: "1.500,00", starts_on: "2026-12-01", ends_on: "" });
    expect(ok).toMatchObject({ name: "Botox", code: "botox-dez", utm_campaign: "botox_dez", spend: 150000, starts_on: "2026-12-01", ends_on: null });
    expect(campaignSchema.safeParse({ name: "X", code: "#" }).success).toBe(false);
    expect(campaignSchema.safeParse({ name: "X", code: "ab", spend: "abc" }).success).toBe(false);
    expect(campaignSchema.safeParse({ name: "X", code: "ab", starts_on: "2026-12-10", ends_on: "2026-12-01" }).success).toBe(false);
  });

  it("custo por contato, por agendamento e por comparecimento", () => {
    const m = campaignMetrics({ spendCents: 150000, contacts: 30, bookings: 10, attended: 8, noShows: 2, won: 3, wonValueCents: 450000 });
    expect(m.costPerContact).toBe(5000);
    expect(m.costPerBooking).toBe(15000);
    expect(m.costPerAttendance).toBe(18750);
    expect(m.bookingRate).toBeCloseTo(1 / 3);
    expect(m.attendance).toBe(0.8);
    expect(m.roas).toBe(3);
    const empty = campaignMetrics({ spendCents: 0, contacts: 0, bookings: 0, attended: 0, noShows: 0, won: 0, wonValueCents: 0 });
    expect(empty).toEqual({ costPerContact: null, costPerBooking: null, costPerAttendance: null, bookingRate: null, attendance: null, roas: null });
  });

  it("texto pronto do anúncio leva o código que o banco reconhece", () => {
    const text = campaignWhatsappText("botox-dez");
    expect(text).toBe("Olá! Vi o anúncio e quero saber mais. #botox-dez");
    expect(campaignCodesInText(text)).toEqual(["botox-dez"]);
    expect(campaignCodesInText("sem código # aqui")).toEqual([]);
  });
});
