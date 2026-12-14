import { z } from "zod";
import { zonedParts, zonedTimeToUtc } from "./atendimento";
import { slugSchema, uuidSchema } from "./schemas";

/**
 * Agenda própria (Fase 8a, ADR 0032). Regras puras: horários livres a partir da semana,
 * das exceções e do que já está ocupado; validação dos tipos de reunião e dos horários;
 * convite .ics; textos dos e-mails. Tudo em UTC por dentro; o fuso só na borda.
 */

export const BOOKING_LOCATION_KINDS = ["google_meet", "telefone", "presencial", "link"] as const;
export type BookingLocationKind = (typeof BOOKING_LOCATION_KINDS)[number];
export const BOOKING_LOCATION_LABELS: Record<BookingLocationKind, string> = {
  google_meet: "Google Meet",
  telefone: "Telefone",
  presencial: "Presencial",
  link: "Outro link (Zoom, Teams…)",
};

export const BOOKING_STATUSES = ["agendada", "cancelada", "nao_compareceu", "realizada"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  agendada: "Agendada",
  cancelada: "Cancelada",
  nao_compareceu: "Não compareceu",
  realizada: "Realizada",
};

export const BOOKING_SOURCE_LABELS = { pagina: "Página de agendamento", ai_agent: "Agente de IA", equipe: "Equipe", api: "API" } as const;

/** 0 = domingo … 6 = sábado (igual ao Date.getUTCDay). */
export const WEEKDAY_LABELS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"] as const;

export type TimeInterval = [string, string];
export type WeeklyHours = Partial<Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", TimeInterval[]>>;
export type DateOverride = { date: string; intervals: TimeInterval[] };

// ============================================================================
// Validação
// ============================================================================

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const timeZoneSchema = z.string().trim().min(1).max(64).refine(isValidTimeZone, "Fuso horário inválido.");

const intervalSchema = z
  .tuple([z.string().regex(TIME_RE, "Hora inválida (use 09:00)."), z.string().regex(TIME_RE, "Hora inválida (use 18:00).")])
  .refine(([a, b]) => minutesOf(a) < minutesOf(b), "O fim precisa ser depois do início.");

/** Intervalos do dia em ordem, sem sobreposição. */
const dayIntervalsSchema = z
  .array(intervalSchema)
  .max(12)
  .transform((list) => [...list].sort((x, y) => minutesOf(x[0]) - minutesOf(y[0])))
  .refine((list) => list.every((x, i) => i === 0 || minutesOf(list[i - 1]![1]) <= minutesOf(x[0])), "Os horários do mesmo dia se sobrepõem.");

export const weeklyHoursSchema = z.partialRecord(z.enum(["0", "1", "2", "3", "4", "5", "6"]), dayIntervalsSchema);

export const dateOverrideSchema = z.object({
  date: z.string().regex(DATE_RE, "Data inválida."),
  intervals: dayIntervalsSchema,
});

export const scheduleSchema = z.object({
  timezone: timeZoneSchema,
  weekly: weeklyHoursSchema,
  overrides: z
    .array(dateOverrideSchema)
    .max(366)
    .refine((list) => new Set(list.map((o) => o.date)).size === list.length, "A mesma data aparece duas vezes."),
});
export type ScheduleInput = z.infer<typeof scheduleSchema>;

/** Lê o jsonb do banco sem confiar no formato (linha antiga ou mexida à mão vira vazio). */
export function readWeekly(value: unknown): WeeklyHours {
  const r = weeklyHoursSchema.safeParse(value);
  return r.success ? (r.data as WeeklyHours) : {};
}
export function readOverrides(value: unknown): DateOverride[] {
  const r = z.array(dateOverrideSchema).safeParse(value);
  return r.success ? (r.data as DateOverride[]) : [];
}

export const bookingQuestionSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, "Chave inválida."),
  label: z.string().trim().min(1, "Escreva a pergunta.").max(200),
  kind: z.enum(["texto", "paragrafo"]).default("texto"),
  required: z.boolean().default(false),
});
export type BookingQuestion = z.infer<typeof bookingQuestionSchema>;

export function readQuestions(value: unknown): BookingQuestion[] {
  const r = z.array(bookingQuestionSchema).max(10).safeParse(value);
  return r.success ? r.data : [];
}

/** "Qual o faturamento da empresa?" → "qual_o_faturamento_da_empresa" (chave do formulário). */
export function questionKey(label: string, taken: ReadonlySet<string> = new Set()): string {
  const base =
    label
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "p_$1")
      .slice(0, 36) || "pergunta";
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
}

const checkbox = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());

const intIn = (min: number, max: number, msg: string) => z.coerce.number().int(msg).min(min, msg).max(max, msg);

export const eventTypeSchema = z
  .object({
    owner_user_id: uuidSchema.optional(),
    slug: slugSchema,
    name: z.string().trim().min(1, "Dê um nome à reunião.").max(80),
    description: z.string().trim().max(1000).default(""),
    duration_minutes: intIn(5, 480, "Duração entre 5 e 480 minutos."),
    location_kind: z.enum(BOOKING_LOCATION_KINDS),
    location_value: z.string().trim().max(500).default(""),
    buffer_before_minutes: intIn(0, 240, "Intervalo entre 0 e 240 minutos.").default(0),
    buffer_after_minutes: intIn(0, 240, "Intervalo entre 0 e 240 minutos.").default(0),
    min_notice_minutes: intIn(0, 43200, "Antecedência entre 0 e 30 dias.").default(240),
    max_days_ahead: intIn(1, 365, "Entre 1 e 365 dias.").default(30),
    slot_step_minutes: intIn(5, 240, "Entre 5 e 240 minutos.").default(30),
    daily_limit: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), intIn(1, 50, "Limite entre 1 e 50 por dia.").nullable()),
    questions: z.array(bookingQuestionSchema).max(10, "No máximo 10 perguntas.").default([]),
    pipeline_id: uuidSchema.nullable().default(null),
    stage_id: uuidSchema.nullable().default(null),
    email_note: z.string().trim().max(1000).default(""),
    // Fase 8b: avisos e lembretes no WhatsApp (caixa desmarcada no formulário = false).
    whatsapp_notices: checkbox,
    remind_day_before: checkbox,
    remind_hour_before: checkbox,
    // Fase 8d: página pública /agendar ligada (desligada = só o agente e a equipe marcam).
    public_page: checkbox,
    status: z.enum(["ativo", "pausado"]).default("ativo"),
  })
  .refine((t) => (t.pipeline_id === null) === (t.stage_id === null), { message: "Escolha o funil e a etapa.", path: ["stage_id"] })
  .refine((t) => t.location_kind !== "presencial" || t.location_value.length > 0, { message: "Informe o endereço.", path: ["location_value"] })
  .refine((t) => t.location_kind !== "link" || /^https:\/\/\S+$/.test(t.location_value), {
    message: "Informe o link (https://…).",
    path: ["location_value"],
  })
  .refine((t) => new Set(t.questions.map((q) => q.key)).size === t.questions.length, { message: "Perguntas repetidas.", path: ["questions"] });
export type EventTypeInput = z.infer<typeof eventTypeSchema>;

/** Dados que a pessoa preenche na página pública (e o agente, na 8b). */
export const publicBookingSchema = z.object({
  start: z.iso.datetime({ offset: true, message: "Horário inválido." }),
  timezone: timeZoneSchema.catch("America/Sao_Paulo"),
  name: z.string().trim().min(2, "Informe seu nome.").max(120),
  email: z.email("E-mail inválido.").trim().toLowerCase().max(254),
  phone: z.string().trim().max(32).default(""),
  answers: z.record(z.string(), z.string().trim().max(2000)).default({}),
});
export type PublicBookingInput = z.infer<typeof publicBookingSchema>;

/** Respostas obrigatórias que faltaram (pelo rótulo da pergunta). */
export function missingAnswers(questions: readonly BookingQuestion[], answers: Record<string, string>): string[] {
  return questions.filter((q) => q.required && !answers[q.key]?.trim()).map((q) => q.label);
}

/** Só as respostas das perguntas do tipo (o resto do formulário é ignorado). */
export function pickAnswers(questions: readonly BookingQuestion[], answers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(questions.filter((q) => answers[q.key]?.trim()).map((q) => [q.key, answers[q.key]!.trim()]));
}

// ============================================================================
// Horários livres
// ============================================================================

export type SlotRules = {
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  slotStepMinutes: number;
  dailyLimit: number | null;
};

export type BusyInterval = { start: Date; end: Date };

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-10" da data no fuso. */
export function localDateKey(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Inícios livres (UTC, em ordem) entre `from` e `to`, respeitando:
 * - semana e exceções por data, no fuso da agenda;
 * - antecedência mínima e até quantos dias à frente (a partir de `now`);
 * - o que está ocupado (`busy`: reuniões do Vendzen e "ocupado" do Google), com os
 *   intervalos antes/depois em volta do horário candidato;
 * - o limite por dia (`typeBookings`: inícios das reuniões agendadas deste tipo).
 */
export function computeSlots(opts: {
  timezone: string;
  weekly: WeeklyHours;
  overrides: readonly DateOverride[];
  rules: SlotRules;
  busy: readonly BusyInterval[];
  typeBookings?: readonly Date[];
  now: Date;
  from: Date;
  to: Date;
}): Date[] {
  const { timezone: tz, rules } = opts;
  const earliest = Math.max(opts.from.getTime(), opts.now.getTime() + rules.minNoticeMinutes * MIN_MS);
  const latest = Math.min(opts.to.getTime(), opts.now.getTime() + rules.maxDaysAhead * DAY_MS);
  if (earliest >= latest || rules.durationMinutes <= 0) return [];

  const overrides = new Map(opts.overrides.map((o) => [o.date, o.intervals]));
  const perDay = new Map<string, number>();
  for (const s of opts.typeBookings ?? []) {
    const k = localDateKey(s, tz);
    perDay.set(k, (perDay.get(k) ?? 0) + 1);
  }
  const busy = [...opts.busy].map((b) => [b.start.getTime(), b.end.getTime()] as const);
  const step = Math.max(5, rules.slotStepMinutes);

  const first = zonedParts(new Date(earliest), tz);
  const last = zonedParts(new Date(latest), tz);
  const out: number[] = [];
  for (let t = Date.UTC(first.year, first.month - 1, first.day); t <= Date.UTC(last.year, last.month - 1, last.day); t += DAY_MS) {
    const day = new Date(t);
    const [y, m, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
    const key = `${y}-${pad(m)}-${pad(d)}`;
    if (rules.dailyLimit !== null && (perDay.get(key) ?? 0) >= rules.dailyLimit) continue;
    const intervals = overrides.get(key) ?? opts.weekly[String(day.getUTCDay()) as keyof WeeklyHours] ?? [];
    for (const [a, b] of intervals) {
      const endMin = minutesOf(b);
      for (let min = minutesOf(a); min + rules.durationMinutes <= endMin; min += step) {
        const start = zonedTimeToUtc(y, m, d, Math.floor(min / 60), min % 60, tz).getTime();
        if (start < earliest || start >= latest) continue;
        const blockStart = start - rules.bufferBeforeMinutes * MIN_MS;
        const blockEnd = start + (rules.durationMinutes + rules.bufferAfterMinutes) * MIN_MS;
        if (busy.some(([bs, be]) => bs < blockEnd && be > blockStart)) continue;
        out.push(start);
      }
    }
  }
  return [...new Set(out)].sort((x, y) => x - y).map((v) => new Date(v));
}

/** O horário pedido ainda está livre? (mesma regra da lista, olhando só aquele início). */
export function isSlotFree(start: Date, opts: Omit<Parameters<typeof computeSlots>[0], "from" | "to">): boolean {
  const from = new Date(start.getTime() - DAY_MS);
  const to = new Date(start.getTime() + DAY_MS);
  return computeSlots({ ...opts, from, to }).some((s) => s.getTime() === start.getTime());
}

// ============================================================================
// Textos
// ============================================================================

const whenFormatters = new Map<string, Intl.DateTimeFormat>();
/** "quinta-feira, 10 de dezembro, 14:00" no fuso. */
export function formatBookingWhen(date: Date, timeZone: string): string {
  let f = whenFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("pt-BR", { timeZone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    whenFormatters.set(timeZone, f);
  }
  return f.format(date).replace(" às ", ", ");
}

/** "Horário de Brasília" e afins (nome longo do fuso, em português). */
export function timeZoneLabel(timeZone: string, at = new Date()): string {
  const part = new Intl.DateTimeFormat("pt-BR", { timeZone, timeZoneName: "long" }).formatToParts(at).find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

export type BookingMailData = {
  inviteeName: string;
  hostName: string;
  orgName: string;
  title: string;
  start: Date;
  end: Date;
  timezone: string;
  locationKind: BookingLocationKind;
  locationValue: string;
  meetUrl: string | null;
  manageUrl: string | null;
  /** Fase 8d: tipo sem página pública. O link só cancela; outro horário, pela conversa do WhatsApp. */
  rescheduleByChat?: boolean;
  note?: string;
  cancelReason?: string | null;
  /** Fase 12b: presença já confirmada (o lembrete de véspera só pede confirmação se não estiver). */
  confirmed?: boolean;
};

export function bookingLocationLine(d: Pick<BookingMailData, "locationKind" | "locationValue" | "meetUrl">): string {
  switch (d.locationKind) {
    case "google_meet":
      return d.meetUrl ? `Google Meet: ${d.meetUrl}` : "Online (o link da chamada vai por e-mail antes da reunião)";
    case "telefone":
      return d.locationValue ? `Por telefone: ${d.locationValue}` : "Por telefone (vamos ligar para o número que você informou)";
    case "presencial":
      return `Endereço: ${d.locationValue}`;
    case "link":
      return `Link: ${d.locationValue}`;
  }
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Linha do link de gerenciar. Sem página pública (8d), o link só cancela e remarcar é pelo WhatsApp. */
export function bookingManageLine(d: Pick<BookingMailData, "manageUrl" | "rescheduleByChat">, channel: "email" | "whatsapp"): string {
  if (!d.manageUrl) return "";
  if (!d.rescheduleByChat) return `\n\nPrecisa remarcar ou cancelar? ${d.manageUrl}`;
  const chat = channel === "whatsapp" ? "é só responder aqui" : "é só responder na nossa conversa do WhatsApp";
  return `\n\nPrecisa de outro horário? ${chat}. Para cancelar: ${d.manageUrl}`;
}

/** Rótulo do botão do e-mail. */
export function bookingManageAction(d: Pick<BookingMailData, "manageUrl" | "rescheduleByChat">): string {
  return d.rescheduleByChat ? "Cancelar reunião" : "Remarcar ou cancelar";
}

/** E-mail para quem marcou: confirmação, remarcação ou cancelamento. */
export function inviteeEmail(kind: "confirmacao" | "remarcacao" | "cancelamento", d: BookingMailData): { subject: string; text: string } {
  const when = `${formatBookingWhen(d.start, d.timezone)} (${timeZoneLabel(d.timezone, d.start)})`;
  const minutes = Math.round((d.end.getTime() - d.start.getTime()) / MIN_MS);
  const details = [d.title, `Quando: ${when}`, `Duração: ${minutes} minutos`, bookingLocationLine(d)].join("\n");
  const manage = bookingManageLine(d, "email");
  const note =d.note?.trim() ? `\n\n${d.note.trim()}` : "";
  const hi = `Olá, ${firstName(d.inviteeName)}!`;
  if (kind === "cancelamento") {
    return {
      subject: `Reunião cancelada: ${d.title}`,
      text: `${hi}\n\nA reunião com ${d.hostName} (${d.orgName}) foi cancelada.\n\n${details}${d.cancelReason ? `\n\nMotivo: ${d.cancelReason}` : ""}\n\nSe quiser, é só marcar outro horário.`,
    };
  }
  const lead = kind === "remarcacao" ? `Sua reunião com ${d.hostName} (${d.orgName}) mudou de horário.` : `Sua reunião com ${d.hostName} (${d.orgName}) está confirmada.`;
  return {
    subject: `${kind === "remarcacao" ? "Reunião remarcada" : "Reunião confirmada"}: ${d.title}, ${formatBookingWhen(d.start, d.timezone)}`,
    text: `${hi}\n\n${lead}\n\n${details}${note}${manage}`,
  };
}

/** E-mail para quem atende. */
export function hostEmail(
  kind: "confirmacao" | "remarcacao" | "cancelamento",
  d: BookingMailData & { inviteeEmail: string | null; inviteePhone: string | null; answers: { label: string; value: string }[]; bookingUrl: string },
): { subject: string; text: string } {
  const when = `${formatBookingWhen(d.start, d.timezone)} (${timeZoneLabel(d.timezone, d.start)})`;
  const title = { confirmacao: "Nova reunião", remarcacao: "Reunião remarcada", cancelamento: "Reunião cancelada" }[kind];
  const lines = [
    `${title}: ${d.title} com ${d.inviteeName}`,
    `Quando: ${when}`,
    bookingLocationLine(d),
    d.inviteeEmail ? `E-mail: ${d.inviteeEmail}` : null,
    d.inviteePhone ? `WhatsApp: ${d.inviteePhone}` : null,
    ...d.answers.map((a) => `${a.label}: ${a.value}`),
    kind === "cancelamento" && d.cancelReason ? `Motivo: ${d.cancelReason}` : null,
    "",
    `Ver no Vendzen: ${d.bookingUrl}`,
  ].filter((l): l is string => l !== null);
  return { subject: `${title}: ${d.inviteeName}, ${formatBookingWhen(d.start, d.timezone)}`, text: lines.join("\n") };
}

// ============================================================================
// Convite .ics (RFC 5545)
// ============================================================================

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Dobra linhas de mais de 75 bytes (continuação começa com espaço). */
const utf8 = new TextEncoder();
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = utf8.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildIcs(e: {
  uid: string;
  sequence: number;
  method: "REQUEST" | "CANCEL";
  start: Date;
  end: Date;
  title: string;
  description: string;
  location: string;
  organizerName: string;
  organizerEmail: string;
  attendeeName: string;
  attendeeEmail: string;
  now?: Date;
}): string {
  const cancelled = e.method === "CANCEL";
  const lines = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Vendzen//Agenda//PT-BR",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${e.method}`,
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${icsDate(e.now ?? new Date())}`,
    `DTSTART:${icsDate(e.start)}`,
    `DTEND:${icsDate(e.end)}`,
    `SUMMARY:${icsText(e.title)}`,
    `DESCRIPTION:${icsText(e.description)}`,
    `LOCATION:${icsText(e.location)}`,
    `ORGANIZER;CN=${icsText(e.organizerName)}:mailto:${e.organizerEmail}`,
    `ATTENDEE;CN=${icsText(e.attendeeName)};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${e.attendeeEmail}`,
    `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    "TRANSP:OPAQUE",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// Formulários em texto (telas da equipe): "09:00-12:00, 14:00-18:00", uma exceção por linha,
// uma pergunta por linha. Leves e acessíveis, sem editor de grade.
// ---------------------------------------------------------------------------

const INTERVAL_TEXT_RE = /^([01]?\d|2[0-3])[:h]([0-5]\d)?\s*(?:-|–|às|a)\s*([01]?\d|2[0-4])[:h]([0-5]\d)?$/i;

/** "9h-12h, 14:00-18:00" → [["09:00","12:00"],["14:00","18:00"]]. Vazio = folga. null = formato inválido. */
export function parseIntervalsText(text: string): TimeInterval[] | null {
  const parts = text
    .split(/[,;\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: TimeInterval[] = [];
  for (const p of parts) {
    const m = INTERVAL_TEXT_RE.exec(p);
    if (!m) return null;
    const hhmm = (h: string, mm: string | undefined) => `${h.padStart(2, "0")}:${mm ?? "00"}`;
    out.push([hhmm(m[1]!, m[2]), hhmm(m[3]!, m[4])]);
  }
  return out;
}

export function intervalsToText(list: readonly TimeInterval[] | undefined): string {
  return (list ?? []).map(([a, b]) => `${a}-${b}`).join(", ");
}

/** Uma exceção por linha: "2026-12-25: folga" ou "24/12/2026: 09:00-12:00". */
export function parseOverridesText(text: string): { ok: true; overrides: DateOverride[] } | { ok: false; line: string } {
  const overrides: DateOverride[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})\s*[:\-–]?\s*(.*)$/.exec(line);
    if (!m) return { ok: false, line };
    const date = m[1]!.includes("/") ? m[1]!.split("/").reverse().join("-") : m[1]!;
    const rest = m[2]!.trim();
    const intervals = /^(folga|fechado|feriado|)$/i.test(rest) ? [] : parseIntervalsText(rest);
    if (!intervals) return { ok: false, line };
    overrides.push({ date, intervals });
  }
  return { ok: true, overrides };
}

export function overridesToText(list: readonly DateOverride[]): string {
  return [...list]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((o) => `${o.date}: ${o.intervals.length ? intervalsToText(o.intervals) : "folga"}`)
    .join("\n");
}

/**
 * Uma pergunta por linha; "*" no fim = obrigatória. Mantém a chave das perguntas que já
 * existiam (mesmo rótulo), para as respostas antigas continuarem com o rótulo certo.
 */
export function questionsFromLines(text: string, previous: readonly BookingQuestion[] = []): BookingQuestion[] {
  const taken = new Set<string>();
  const out: BookingQuestion[] = [];
  for (const raw of text.split("\n")) {
    let label = raw.trim();
    if (!label) continue;
    const required = label.endsWith("*");
    if (required) label = label.slice(0, -1).trim();
    if (!label) continue;
    const kept = previous.find((q) => q.label.toLowerCase() === label.toLowerCase() && !taken.has(q.key));
    const key = kept?.key ?? questionKey(label, new Set([...taken, ...previous.map((q) => q.key)]));
    taken.add(key);
    out.push({ key, label: label.slice(0, 200), kind: label.length > 60 ? "paragrafo" : "texto", required });
  }
  return out;
}

export function questionsToLines(list: readonly BookingQuestion[]): string {
  return list.map((q) => `${q.label}${q.required ? " *" : ""}`).join("\n");
}

/** "2026-12-10" + "14:30" no fuso → instante UTC. null se a data/hora não existe. */
export function localDateTimeToUtc(date: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t || !isValidTimeZone(timeZone)) return null;
  const at = zonedTimeToUtc(Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2]), timeZone);
  return localDateKey(at, timeZone) === date ? at : null;
}

// ============================================================================
// Fase 8b: agente de IA e WhatsApp (ADR 0033)
// ============================================================================

export type BookingNoticeKind = "confirmacao" | "remarcacao" | "cancelamento" | "dia_antes" | "hora_antes";

/** Mensagem curta de WhatsApp para quem marcou (sem markdown; o link do Meet vai junto). */
export function bookingWhatsappText(kind: BookingNoticeKind, d: BookingMailData): string {
  const when = formatBookingWhen(d.start, d.timezone);
  const where = bookingLocationLine(d);
  const manage = bookingManageLine(d, "whatsapp");
  const hi =`Olá, ${firstName(d.inviteeName)}!`;
  switch (kind) {
    case "confirmacao":
      return `${hi} Sua reunião "${d.title}" com ${d.hostName} está confirmada para ${when}.\n\n${where}${manage}`;
    case "remarcacao":
      return `${hi} Sua reunião "${d.title}" com ${d.hostName} mudou para ${when}.\n\n${where}${manage}`;
    case "cancelamento":
      return `${hi} Sua reunião "${d.title}" de ${when} foi cancelada.${d.cancelReason ? ` Motivo: ${d.cancelReason}` : ""} Se quiser, é só marcar outro horário.`;
    case "dia_antes":
      return `${hi} Passando para lembrar da sua reunião "${d.title}" com ${d.hostName} amanhã, ${when}.\n\n${where}${manage}${d.confirmed ? "" : "\n\nPode confirmar sua presença? É só responder esta mensagem."}`;
    case "hora_antes":
      return `${hi} Sua reunião "${d.title}" com ${d.hostName} começa daqui a pouco, ${when}.\n\n${where}`;
  }
}

/**
 * Horários livres para o agente (ferramenta ver_horarios): até `maxDays` dias com até
 * `perDay` horários cada, no fuso dado. Cada horário leva o código ISO que o agente devolve
 * em agendar_reuniao (ele nunca escreve um horário de cabeça).
 */
export function formatSlotsForAgent(slots: readonly Date[], timeZone: string, opts: { maxDays?: number; perDay?: number } = {}): string {
  const maxDays = opts.maxDays ?? 4;
  const perDay = opts.perDay ?? 6;
  if (!slots.length) return "Nenhum horário livre nos próximos dias.";
  const byDay = new Map<string, Date[]>();
  for (const s of slots) {
    const k = localDateKey(s, timeZone);
    if (!byDay.has(k) && byDay.size >= maxDays) break;
    byDay.set(k, [...(byDay.get(k) ?? []), s]);
  }
  const dayFmt = new Intl.DateTimeFormat("pt-BR", { timeZone, weekday: "long", day: "numeric", month: "long" });
  const timeFmt = new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" });
  const lines: string[] = [];
  for (const list of byDay.values()) {
    const shown = list.slice(0, perDay).map((d) => `${timeFmt.format(d)} = ${d.toISOString()}`);
    lines.push(`- ${dayFmt.format(list[0]!)}: ${shown.join("; ")}${list.length > perDay ? ` (e mais ${list.length - perDay})` : ""}`);
  }
  return lines.join("\n");
}
