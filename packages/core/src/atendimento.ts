import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Operação do atendimento (Fase 3b): anti-ban (ADR 0014), STOP, respostas rápidas e os
 * contratos das telas e da API. Funções puras: o worker e o servidor usam as mesmas regras.
 */

// ============================================================================
// Fuso horário (sem dependência): partes locais e conversão local → UTC
// ============================================================================

export type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  let f = partsFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
    partsFormatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: weekdays.indexOf(p.weekday ?? "Sun"),
  };
}

/** Diferença (ms) entre o relógio local do fuso e o UTC naquele instante. */
function offsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return asUtc - Math.floor(date.getTime() / 60_000) * 60_000;
}

/** Instante UTC de uma data/hora local (dia pode passar do fim do mês: Date.UTC normaliza). */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetMs(new Date(guess), timeZone);
  // Segunda passada acerta a virada de horário de verão.
  return new Date(guess - offsetMs(new Date(first), timeZone));
}

/** Meia-noite local seguinte. */
export function nextLocalMidnight(now: Date, timeZone: string): Date {
  const p = zonedParts(now, timeZone);
  return zonedTimeToUtc(p.year, p.month, p.day + 1, 0, 0, timeZone);
}

export function startOfLocalDay(now: Date, timeZone: string): Date {
  const p = zonedParts(now, timeZone);
  return zonedTimeToUtc(p.year, p.month, p.day, 0, 0, timeZone);
}

/** "às 08:00", "amanhã às 08:00" ou "em 12/03 às 08:00", no fuso da organização. */
export function describeRelease(now: Date, until: Date, timeZone: string): string {
  const a = zonedParts(now, timeZone);
  const b = zonedParts(until, timeZone);
  const hhmm = `${String(b.hour).padStart(2, "0")}:${String(b.minute).padStart(2, "0")}`;
  const dayA = Date.UTC(a.year, a.month - 1, a.day);
  const dayB = Date.UTC(b.year, b.month - 1, b.day);
  const diff = Math.round((dayB - dayA) / 86_400_000);
  if (diff <= 0) return `às ${hhmm}`;
  if (diff === 1) return `amanhã às ${hhmm}`;
  return `em ${String(b.day).padStart(2, "0")}/${String(b.month).padStart(2, "0")} às ${hhmm}`;
}

// ============================================================================
// Anti-ban (ADR 0014)
// ============================================================================

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const sendWindowSchema = z
  .object({
    start: z.string().regex(HHMM, "Use HH:MM."),
    end: z.string().regex(HHMM, "Use HH:MM."),
    days: z.array(z.number().int().min(0).max(6)).min(1, "Escolha pelo menos um dia.").max(7),
  })
  .refine((w) => w.start !== w.end, { message: "Início e fim não podem ser iguais.", path: ["end"] });
export type SendWindow = z.infer<typeof sendWindowSchema>;

export const warmupStepsSchema = z
  .array(z.object({ until_day: z.number().int().min(1).max(90), daily: z.number().int().min(1).max(100_000) }))
  .max(10)
  .refine((steps) => steps.every((s, i) => i === 0 || s.until_day > steps[i - 1]!.until_day), {
    message: "Os degraus precisam estar em ordem crescente de dias.",
  });
export type WarmupStep = z.infer<typeof warmupStepsSchema>[number];

export type AntiBanConfig = {
  timeZone: string;
  hourlyLimit: number | null;
  dailyLimit: number | null;
  window: SendWindow | null;
  warmupEnabled: boolean;
  warmupStartedAt: Date | null;
  warmupSteps: WarmupStep[];
  minIntervalMs: number;
  jitterMs: number;
};

export type SendUsage = {
  /** Enviadas na última hora e a mais antiga delas. */
  lastHour: number;
  oldestInLastHour: Date | null;
  /** Enviadas desde a meia-noite local. */
  today: number;
  lastDispatchedAt: Date | null;
};

export type AntiBanVerdict =
  | { kind: "send" }
  /** Retida com motivo visível; sai sozinha em `until`. */
  | { kind: "hold"; until: Date; reason: string }
  /** Só espaçamento entre envios (segundos): não muda o status da mensagem. */
  | { kind: "wait"; until: Date };

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Dentro da janela? Janela que cruza a meia-noite (22:00–06:00) vale pelo dia em que abriu. */
export function inSendWindow(now: Date, w: SendWindow, timeZone: string): boolean {
  const p = zonedParts(now, timeZone);
  const t = p.hour * 60 + p.minute;
  const start = minutes(w.start);
  const end = minutes(w.end);
  if (start < end) return w.days.includes(p.weekday) && t >= start && t < end;
  if (t >= start) return w.days.includes(p.weekday);
  if (t < end) return w.days.includes((p.weekday + 6) % 7);
  return false;
}

/** Próxima abertura da janela (até 8 dias à frente). */
export function nextWindowOpening(now: Date, w: SendWindow, timeZone: string): Date {
  const p = zonedParts(now, timeZone);
  const start = minutes(w.start);
  for (let d = 0; d <= 8; d++) {
    const weekday = (p.weekday + d) % 7;
    if (!w.days.includes(weekday)) continue;
    const candidate = zonedTimeToUtc(p.year, p.month, p.day + d, Math.floor(start / 60), start % 60, timeZone);
    if (candidate.getTime() > now.getTime()) return candidate;
  }
  return new Date(now.getTime() + 24 * 3_600_000);
}

/** Dia do aquecimento (1 = primeiro dia) e o teto diário vigente; null = aquecimento concluído. */
export function warmupStatus(now: Date, cfg: Pick<AntiBanConfig, "warmupEnabled" | "warmupStartedAt" | "warmupSteps">) {
  if (!cfg.warmupEnabled || cfg.warmupSteps.length === 0) return null;
  const started = cfg.warmupStartedAt ?? now;
  const day = Math.max(1, Math.floor((now.getTime() - started.getTime()) / 86_400_000) + 1);
  const step = cfg.warmupSteps.find((s) => day <= s.until_day);
  if (!step) return null;
  return { day, totalDays: cfg.warmupSteps.at(-1)!.until_day, daily: step.daily };
}

/**
 * Regras do número, na ordem do plano: janela de horário → teto por hora → teto por dia →
 * intervalo mínimo + jitter. O opt-out e o aquecimento dependem da mensagem (ver `warmupHold`).
 */
export function evaluateChannel(now: Date, cfg: AntiBanConfig, usage: SendUsage, random = Math.random): AntiBanVerdict {
  const tz = cfg.timeZone;
  if (cfg.window && !inSendWindow(now, cfg.window, tz)) {
    const until = nextWindowOpening(now, cfg.window, tz);
    return { kind: "hold", until, reason: `Fora do horário de envio: sai ${describeRelease(now, until, tz)}.` };
  }
  if (cfg.hourlyLimit != null && usage.lastHour >= cfg.hourlyLimit) {
    const oldest = usage.oldestInLastHour ?? now;
    const until = new Date(Math.max(now.getTime() + 1000, oldest.getTime() + 3_600_000));
    return {
      kind: "hold",
      until,
      reason: `Limite de ${cfg.hourlyLimit} mensagens por hora deste número: sai ${describeRelease(now, until, tz)}.`,
    };
  }
  if (cfg.dailyLimit != null && usage.today >= cfg.dailyLimit) {
    const midnight = nextLocalMidnight(now, tz);
    const until = cfg.window && !inSendWindow(midnight, cfg.window, tz) ? nextWindowOpening(midnight, cfg.window, tz) : midnight;
    return {
      kind: "hold",
      until,
      reason: `Limite de ${cfg.dailyLimit} mensagens por dia deste número: sai ${describeRelease(now, until, tz)}.`,
    };
  }
  if (usage.lastDispatchedAt && (cfg.minIntervalMs > 0 || cfg.jitterMs > 0)) {
    const gap = cfg.minIntervalMs + Math.floor(random() * cfg.jitterMs);
    const until = usage.lastDispatchedAt.getTime() + gap;
    if (until > now.getTime()) return { kind: "wait", until: new Date(until) };
  }
  return { kind: "send" };
}

/**
 * Aquecimento: nos primeiros dias, teto menor para quem NÃO escreveu nas últimas 24 h.
 * Responder quem acabou de escrever não puxa conversa fria, então não é retido.
 */
export function warmupHold(
  now: Date,
  cfg: AntiBanConfig,
  usage: Pick<SendUsage, "today">,
  lastInboundAt: Date | null,
): Extract<AntiBanVerdict, { kind: "hold" }> | null {
  const isReply = lastInboundAt != null && now.getTime() - lastInboundAt.getTime() < 24 * 3_600_000;
  if (isReply) return null;
  const w = warmupStatus(now, cfg);
  if (!w || usage.today < w.daily) return null;
  const midnight = nextLocalMidnight(now, cfg.timeZone);
  const until = cfg.window && !inSendWindow(midnight, cfg.window, cfg.timeZone)
    ? nextWindowOpening(midnight, cfg.window, cfg.timeZone)
    : midnight;
  return {
    kind: "hold",
    until,
    reason:
      `Aquecimento do número (dia ${w.day} de ${w.totalDays}): até ${w.daily} mensagens por dia para quem não ` +
      `escreveu nas últimas 24 h. Sai ${describeRelease(now, until, cfg.timeZone)}.`,
  };
}

export const DEFAULT_WARMUP_STEPS: WarmupStep[] = [
  { until_day: 3, daily: 30 },
  { until_day: 7, daily: 80 },
  { until_day: 14, daily: 200 },
];

export const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

const optionalLimit = z.preprocess(
  (v) => (v === "" || v === undefined ? null : v),
  z.coerce.number().int().min(1, "Mínimo 1.").max(100_000).nullable(),
);

export const antiBanSchema = z.object({
  hourly_limit: optionalLimit,
  daily_limit: optionalLimit,
  send_window: sendWindowSchema.nullable(),
  warmup_enabled: z.boolean(),
  warmup_steps: warmupStepsSchema,
  restart_warmup: z.boolean().optional(),
  min_interval_ms: z.coerce.number().int().min(0).max(600_000),
  jitter_ms: z.coerce.number().int().min(0).max(600_000),
});
export type AntiBanInput = z.infer<typeof antiBanSchema>;

// ============================================================================
// STOP
// ============================================================================

export const DEFAULT_STOP_KEYWORDS = ["parar", "sair", "stop", "descadastrar"];

/** Minúsculas, sem acento, sem pontuação nem emoji, espaços colapsados. */
export function normalizeStopText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A mensagem é APENAS uma palavra de parada ("Parar!", "STOP", "sair."). */
export function isStopMessage(body: string | null | undefined, keywords: readonly string[]): boolean {
  if (!body || body.length > 60) return false;
  const text = normalizeStopText(body);
  if (!text) return false;
  return keywords.some((k) => normalizeStopText(k) === text);
}

export const stopKeywordsSchema = z
  .array(z.string().trim().min(2).max(30))
  .min(1, "Deixe pelo menos uma palavra.")
  .max(20)
  .transform((list) => [...new Set(list.map(normalizeStopText).filter(Boolean))]);

// ============================================================================
// Respostas rápidas
// ============================================================================

export type QuickReplyVars = {
  contactName?: string | null;
  attendantName?: string | null;
  organizationName?: string | null;
};

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] ?? "";

/** Variáveis conhecidas viram texto; desconhecidas ficam como estão (a pessoa vê e corrige). */
export function renderQuickReply(template: string, vars: QuickReplyVars): string {
  const values: Record<string, string> = {
    "contato.nome": (vars.contactName ?? "").trim(),
    "contato.primeiro_nome": firstName(vars.contactName),
    "atendente.nome": (vars.attendantName ?? "").trim(),
    "atendente.primeiro_nome": firstName(vars.attendantName),
    "organizacao.nome": (vars.organizationName ?? "").trim(),
  };
  return template.replace(/\{\{\s*([a-z_.]+)\s*\}\}/g, (all, key: string) => (key in values ? values[key]! : all));
}

export const QUICK_REPLY_VARIABLES = [
  "{{contato.nome}}",
  "{{contato.primeiro_nome}}",
  "{{atendente.nome}}",
  "{{atendente.primeiro_nome}}",
  "{{organizacao.nome}}",
] as const;

export const quickReplySchema = z.object({
  shortcut: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^\//, ""))
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "Use letras minúsculas, números, - ou _ (até 32).")),
  title: z.string().trim().min(1, "Dê um título.").max(80),
  body: z.string().trim().min(1, "Escreva o texto.").max(4096),
  sector_id: uuidSchema.nullish(),
});

// ============================================================================
// Setores, disponibilidade, transferência, notas
// ============================================================================

export const sectorSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome ao setor.").max(60),
  round_robin: z.boolean().default(true),
});

export const sectorMemberSchema = z.object({
  user_id: uuidSchema,
  is_supervisor: z.boolean().default(false),
});

export const AVAILABILITY_STATUSES = ["online", "away", "offline"] as const;
export const AVAILABILITY_LABELS: Record<(typeof AVAILABILITY_STATUSES)[number], string> = {
  online: "Disponível",
  away: "Ausente",
  offline: "Offline",
};

export const availabilitySchema = z.object({ status: z.enum(AVAILABILITY_STATUSES) });

export const capacitySchema = z.object({
  user_id: uuidSchema,
  capacity: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().min(1).max(500).nullable()),
});

/** Transferir: para uma pessoa, para um setor, ou nenhum dos dois (devolve para a fila). */
export const assignConversationSchema = z.object({
  user_id: uuidSchema.nullish(),
  sector_id: uuidSchema.nullish(),
  reason: z.string().trim().max(500).nullish(),
});

export const conversationNoteSchema = z.object({ body: z.string().trim().min(1, "Escreva a nota.").max(4000) });

export const draftSchema = z.object({ body: z.string().max(4096) });

export const SNOOZE_OPTIONS = [
  { value: "1h", label: "1 hora", hours: 1 },
  { value: "3h", label: "3 horas", hours: 3 },
  { value: "tomorrow", label: "Amanhã às 9h", hours: null },
  { value: "week", label: "Em 1 semana", hours: 24 * 7 },
] as const;

export const snoozeSchema = z.object({ until: z.coerce.date().nullable() });

/** Amanhã às 9h no fuso da organização. */
export function tomorrowAt9(now: Date, timeZone: string): Date {
  const p = zonedParts(now, timeZone);
  return zonedTimeToUtc(p.year, p.month, p.day + 1, 9, 0, timeZone);
}

export function snoozeUntil(option: string, now: Date, timeZone: string): Date | null {
  const o = SNOOZE_OPTIONS.find((x) => x.value === option);
  if (!o) return null;
  return o.hours == null ? tomorrowAt9(now, timeZone) : new Date(now.getTime() + o.hours * 3_600_000);
}

/** Tempo de espera legível: "agora", "12 min", "2 h", "3 d". */
export function formatWait(since: Date, now: Date): string {
  const min = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** Celular brasileiro com e sem o 9º dígito (o WhatsApp às vezes entrega sem). O primeiro é o canônico. */
export function phoneVariants(e164: string): string[] {
  const m = /^\+55(\d{2})(9?)(\d{8})$/.exec(e164);
  if (!m) return [e164];
  const [, ddd, nine, rest] = m;
  if (!/^[6-9]/.test(rest!)) return [e164];
  return nine ? [e164, `+55${ddd}${rest}`] : [`+55${ddd}9${rest}`, e164];
}

/** Endereços que identificam o contato no opt-out: telefone canônico e/ou chatId do WhatsApp. */
export function optOutAddresses(phoneE164: string | null | undefined, chatId: string | null | undefined): string[] {
  const out: string[] = [];
  if (phoneE164) out.push(phoneVariants(phoneE164)[0]!);
  if (chatId) {
    const digits = /^(\d{8,15})@c\.us$/.exec(chatId)?.[1];
    out.push(digits ? phoneVariants(`+${digits}`)[0]! : chatId);
  }
  return [...new Set(out)];
}
