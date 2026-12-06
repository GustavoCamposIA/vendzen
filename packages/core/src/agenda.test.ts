import { describe, expect, it } from "vitest";
import {
  scheduleSchema,
  bookingManageAction,
  bookingWhatsappText,
  buildIcs,
  computeSlots,
  eventTypeSchema,
  formatBookingWhen,
  formatSlotsForAgent,
  inviteeEmail,
  isSlotFree,
  missingAnswers,
  questionKey,
  type SlotRules,
  type WeeklyHours,
} from "./agenda";

const TZ = "America/Sao_Paulo"; // UTC-3, sem horário de verão
const rules: SlotRules = {
  durationMinutes: 30,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
  minNoticeMinutes: 0,
  maxDaysAhead: 30,
  slotStepMinutes: 30,
  dailyLimit: null,
};
// Quinta, 10/12/2026, 08:00 em São Paulo.
const now = new Date("2026-12-10T11:00:00Z");
const weekly: WeeklyHours = { "4": [["09:00", "11:00"]], "5": [["14:00", "15:00"]] };
const day = { from: new Date("2026-12-10T03:00:00Z"), to: new Date("2026-12-11T03:00:00Z") };
const iso = (ds: Date[]) => ds.map((d) => d.toISOString());

describe("computeSlots", () => {
  it("gera os horários da semana no fuso da agenda", () => {
    expect(iso(computeSlots({ timezone: TZ, weekly, overrides: [], rules, busy: [], now, ...day }))).toEqual([
      "2026-12-10T12:00:00.000Z",
      "2026-12-10T12:30:00.000Z",
      "2026-12-10T13:00:00.000Z",
      "2026-12-10T13:30:00.000Z",
    ]);
  });

  it("respeita antecedência, ocupado com intervalos e limite por dia", () => {
    const notice = computeSlots({ timezone: TZ, weekly, overrides: [], rules: { ...rules, minNoticeMinutes: 90 }, busy: [], now, ...day });
    expect(iso(notice)).toEqual(["2026-12-10T12:30:00.000Z", "2026-12-10T13:00:00.000Z", "2026-12-10T13:30:00.000Z"]);

    // Ocupado 09:30–10:00 local + 15 min de intervalo depois: some 09:00 (encosta no intervalo
    // de antes? não: o intervalo é do candidato) e 09:30; 10:00 só se o "depois" do ocupado não pegar.
    const busy = [{ start: new Date("2026-12-10T12:30:00Z"), end: new Date("2026-12-10T13:00:00Z") }];
    const withBuffer = computeSlots({ timezone: TZ, weekly, overrides: [], rules: { ...rules, bufferAfterMinutes: 15 }, busy, now, ...day });
    expect(iso(withBuffer)).toEqual(["2026-12-10T13:00:00.000Z", "2026-12-10T13:30:00.000Z"]);

    const limited = computeSlots({
      timezone: TZ,
      weekly,
      overrides: [],
      rules: { ...rules, dailyLimit: 1 },
      busy: [],
      typeBookings: [new Date("2026-12-10T19:00:00Z")],
      now,
      ...day,
    });
    expect(limited).toEqual([]);
  });

  it("exceção por data troca ou fecha o dia; não passa do limite de dias", () => {
    const off = computeSlots({ timezone: TZ, weekly, overrides: [{ date: "2026-12-10", intervals: [] }], rules, busy: [], now, ...day });
    expect(off).toEqual([]);
    const other = computeSlots({ timezone: TZ, weekly, overrides: [{ date: "2026-12-10", intervals: [["18:00", "18:30"]] }], rules, busy: [], now, ...day });
    expect(iso(other)).toEqual(["2026-12-10T21:00:00.000Z"]);
    const far = computeSlots({ timezone: TZ, weekly, overrides: [], rules: { ...rules, maxDaysAhead: 1 }, busy: [], now, from: now, to: new Date("2026-12-20T00:00:00Z") });
    expect(far.every((s) => s.getTime() <= now.getTime() + 86_400_000)).toBe(true);
    expect(far.length).toBe(4);
  });

  it("fuso diferente do UTC: Lisboa e Nova York", () => {
    const ny = computeSlots({
      timezone: "America/New_York",
      weekly: { "4": [["09:00", "09:30"]] },
      overrides: [],
      rules,
      busy: [],
      now,
      from: now,
      to: new Date("2026-12-11T12:00:00Z"),
    });
    expect(iso(ny)).toEqual(["2026-12-10T14:00:00.000Z"]); // EST = UTC-5
  });

  it("isSlotFree confere um início só", () => {
    const base = { timezone: TZ, weekly, overrides: [], rules, busy: [], now };
    expect(isSlotFree(new Date("2026-12-10T12:30:00Z"), base)).toBe(true);
    expect(isSlotFree(new Date("2026-12-10T12:15:00Z"), base)).toBe(false);
  });
});

describe("validação", () => {
  it("horários: ordena o dia e recusa sobreposição, hora ou fuso inválido", () => {
    const ok = scheduleSchema.parse({ timezone: TZ, weekly: { "1": [["14:00", "18:00"], ["09:00", "12:00"]] }, overrides: [] });
    expect(ok.weekly["1"]).toEqual([["09:00", "12:00"], ["14:00", "18:00"]]);
    expect(scheduleSchema.safeParse({ timezone: TZ, weekly: { "1": [["09:00", "12:00"], ["11:00", "13:00"]] }, overrides: [] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ timezone: TZ, weekly: { "1": [["18:00", "09:00"]] }, overrides: [] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ timezone: "Lua/Base", weekly: {}, overrides: [] }).success).toBe(false);
  });

  it("tipo de reunião: presencial pede endereço, link pede https, funil e etapa juntos", () => {
    const base = { slug: "diagnostico", name: "Diagnóstico", duration_minutes: "40", location_kind: "google_meet", daily_limit: "" };
    expect(eventTypeSchema.parse(base)).toMatchObject({ duration_minutes: 40, daily_limit: null, questions: [] });
    expect(eventTypeSchema.safeParse({ ...base, location_kind: "presencial" }).success).toBe(false);
    expect(eventTypeSchema.safeParse({ ...base, location_kind: "link", location_value: "http://x" }).success).toBe(false);
    expect(eventTypeSchema.safeParse({ ...base, pipeline_id: "00000000-0000-4000-e000-000000000001" }).success).toBe(false);
  });

  it("perguntas: chave a partir do rótulo e obrigatórias que faltaram", () => {
    expect(questionKey("Qual o faturamento médio?")).toBe("qual_o_faturamento_medio");
    expect(questionKey("Empresa", new Set(["empresa"]))).toBe("empresa_2");
    const qs = [{ key: "empresa", label: "Empresa", kind: "texto" as const, required: true }];
    expect(missingAnswers(qs, { empresa: " " })).toEqual(["Empresa"]);
    expect(missingAnswers(qs, { empresa: "Vendzen" })).toEqual([]);
  });
});

describe("textos e convite", () => {
  const d = {
    inviteeName: "Maria Souza",
    hostName: "Gustavo",
    orgName: "Vendzen",
    title: "Diagnóstico",
    start: new Date("2026-12-10T17:00:00Z"),
    end: new Date("2026-12-10T17:40:00Z"),
    timezone: TZ,
    locationKind: "google_meet" as const,
    locationValue: "",
    meetUrl: "https://meet.google.com/abc-defg-hij",
    manageUrl: "https://app.test/agendar/reuniao/x?t=y",
  };

  it("data por extenso no fuso", () => {
    expect(formatBookingWhen(d.start, TZ)).toMatch(/quinta-feira, 10 de dezembro, 14:00/);
  });

  it("e-mail de confirmação traz o Meet e o link de remarcar", () => {
    const m = inviteeEmail("confirmacao", d);
    expect(m.subject).toMatch(/^Reunião confirmada: Diagnóstico/);
    expect(m.text).toContain("Olá, Maria!");
    expect(m.text).toContain("Google Meet: https://meet.google.com/abc-defg-hij");
    expect(m.text).toContain("Duração: 40 minutos");
    expect(m.text).toContain(d.manageUrl);
    expect(inviteeEmail("cancelamento", { ...d, cancelReason: "Imprevisto" }).text).toContain("Motivo: Imprevisto");
  });

  it("WhatsApp (Fase 8b): confirmação com Meet e remarcar; lembrete de 1 h sem link de remarcar", () => {
    const c = bookingWhatsappText("confirmacao", d);
    expect(c).toContain("Olá, Maria!");
    expect(c).toContain("está confirmada para quinta-feira, 10 de dezembro, 14:00");
    expect(c).toContain("Google Meet: https://meet.google.com/abc-defg-hij");
    expect(c).toContain(`Precisa remarcar ou cancelar? ${d.manageUrl}`);
    expect(bookingWhatsappText("hora_antes", d)).not.toContain(d.manageUrl);
    expect(bookingWhatsappText("dia_antes", d)).toContain("amanhã");
    expect(bookingWhatsappText("cancelamento", { ...d, cancelReason: "Imprevisto" })).toContain("Motivo: Imprevisto");
  });

  it("só pelo agente (Fase 8d): o link só cancela; outro horário é pelo WhatsApp", () => {
    const chat = { ...d, rescheduleByChat: true };
    const w = bookingWhatsappText("confirmacao", chat);
    expect(w).toContain(`Precisa de outro horário? é só responder aqui. Para cancelar: ${d.manageUrl}`);
    expect(w).not.toContain("remarcar");
    const m = inviteeEmail("confirmacao", chat);
    expect(m.text).toContain("é só responder na nossa conversa do WhatsApp");
    expect(m.text).not.toContain("Precisa remarcar");
    expect(bookingManageAction(chat)).toBe("Cancelar reunião");
    expect(bookingManageAction(d)).toBe("Remarcar ou cancelar");
    expect(eventTypeSchema.parse({ slug: "x", name: "X", duration_minutes: 30, location_kind: "google_meet" }).public_page).toBe(false);
    expect(eventTypeSchema.parse({ slug: "x", name: "X", duration_minutes: 30, location_kind: "google_meet", public_page: "on" }).public_page).toBe(true);
  });

  it(".ics com CRLF, texto escapado e linhas dobradas", () => {
    const ics = buildIcs({
      uid: "abc@vendzen",
      sequence: 0,
      method: "REQUEST",
      start: d.start,
      end: d.end,
      title: "Diagnóstico, com vírgula; e ponto e vírgula",
      description: "Linha 1\nLinha 2 " + "x".repeat(120),
      location: d.meetUrl,
      organizerName: "Gustavo",
      organizerEmail: "g@vendzen.test",
      attendeeName: "Maria",
      attendeeEmail: "maria@exemplo.test",
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(ics).toContain("DTSTART:20261210T170000Z\r\n");
    expect(ics).toContain("SUMMARY:Diagnóstico\\, com vírgula\\; e ponto e vírgula");
    expect(ics).toContain("DESCRIPTION:Linha 1\\nLinha 2");
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});

describe("formulários em texto", () => {
  it("intervalos: aceita 9h-12h e 14:00-18:00; recusa lixo; vazio é folga", async () => {
    const { parseIntervalsText, intervalsToText } = await import("./agenda");
    expect(parseIntervalsText("9h-12h, 14:00-18:00")).toEqual([["09:00", "12:00"], ["14:00", "18:00"]]);
    expect(parseIntervalsText("08:30 às 11:45")).toEqual([["08:30", "11:45"]]);
    expect(parseIntervalsText("")).toEqual([]);
    expect(parseIntervalsText("manhã")).toBeNull();
    expect(intervalsToText([["09:00", "12:00"], ["14:00", "18:00"]])).toBe("09:00-12:00, 14:00-18:00");
  });

  it("exceções: data ISO ou brasileira, folga ou horário diferente", async () => {
    const { parseOverridesText, overridesToText } = await import("./agenda");
    const r = parseOverridesText("25/12/2026: folga\n2026-12-24: 9h-12h\n");
    expect(r).toEqual({ ok: true, overrides: [{ date: "2026-12-25", intervals: [] }, { date: "2026-12-24", intervals: [["09:00", "12:00"]] }] });
    expect(parseOverridesText("amanhã: folga")).toEqual({ ok: false, line: "amanhã: folga" });
    expect(overridesToText(r.ok ? r.overrides : [])).toBe("2026-12-24: 09:00-12:00\n2026-12-25: folga");
  });

  it("perguntas: * marca obrigatória e a chave antiga é mantida pelo rótulo", async () => {
    const { questionsFromLines, questionsToLines } = await import("./agenda");
    const prev = [{ key: "empresa_x", label: "Empresa", kind: "texto" as const, required: false }];
    const qs = questionsFromLines("Empresa *\nQual o faturamento médio?\n\n", prev);
    expect(qs).toEqual([
      { key: "empresa_x", label: "Empresa", kind: "texto", required: true },
      { key: "qual_o_faturamento_medio", label: "Qual o faturamento médio?", kind: "texto", required: false },
    ]);
    expect(questionsToLines(qs)).toBe("Empresa *\nQual o faturamento médio?");
  });

  it("data e hora local no fuso; data inexistente vira null", async () => {
    const { localDateTimeToUtc } = await import("./agenda");
    expect(localDateTimeToUtc("2026-12-10", "14:30", TZ)?.toISOString()).toBe("2026-12-10T17:30:00.000Z");
    expect(localDateTimeToUtc("2026-02-30", "10:00", TZ)).toBeNull();
    expect(localDateTimeToUtc("2026-12-10", "25:00", TZ)).toBeNull();
  });
});

describe("horários para o agente (Fase 8b)", () => {
  const at = (iso: string) => new Date(iso);
  const slots = [
    at("2026-12-10T13:00:00Z"),
    at("2026-12-10T13:30:00Z"),
    at("2026-12-10T14:00:00Z"),
    at("2026-12-11T12:00:00Z"),
    at("2026-12-14T12:00:00Z"),
  ];

  it("agrupa por dia no fuso, com o código ISO que o agente devolve", () => {
    const text = formatSlotsForAgent(slots, TZ, { maxDays: 2, perDay: 2 });
    const lines = text.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^- quinta-feira, 10 de dezembro: 10:00 = 2026-12-10T13:00:00.000Z; 10:30 = 2026-12-10T13:30:00.000Z \(e mais 1\)$/);
    expect(lines[1]).toContain("09:00 = 2026-12-11T12:00:00.000Z");
    expect(text).not.toContain("2026-12-14");
  });

  it("sem horário livre diz isso", () => {
    expect(formatSlotsForAgent([], TZ)).toMatch(/Nenhum horário livre/);
  });
});
