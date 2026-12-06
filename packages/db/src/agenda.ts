import { readOverrides, readWeekly, type BusyInterval, type computeSlots, type SlotRules } from "@vendzen/core";
import { sql, type Tx } from "./client";

/**
 * Agenda (ADR 0032/0033): o que a página pública e o agente de IA precisam para calcular os
 * horários livres de um tipo de reunião. A regra em si é `computeSlots` (`@vendzen/core`);
 * aqui só se lê do banco. O "ocupado" do Google vem de fora (`googleBusy`), porque cada
 * processo (web, worker) tem o próprio cliente.
 */

const DAY_MS = 86_400_000;

/** Semana padrão quando a pessoa ainda não salvou horários (a mesma do banco). */
const DEFAULT_WEEKLY = {
  "1": [["09:00", "18:00"]],
  "2": [["09:00", "18:00"]],
  "3": [["09:00", "18:00"]],
  "4": [["09:00", "18:00"]],
  "5": [["09:00", "18:00"]],
} as const;

export async function loadEventType(trx: Tx, org: string, where: { slug: string } | { id: string }) {
  let q = trx
    .selectFrom("booking_event_types as t")
    .leftJoin("profiles as p", "p.id", "t.owner_user_id")
    .leftJoin("availability_schedules as s", (j) => j.onRef("s.organization_id", "=", "t.organization_id").onRef("s.user_id", "=", "t.owner_user_id"))
    .leftJoin("calendar_connections as c", (j) =>
      j.onRef("c.organization_id", "=", "t.organization_id").onRef("c.user_id", "=", "t.owner_user_id").on("c.provider", "=", "google"),
    )
    .select([
      "t.id",
      "t.slug",
      "t.name",
      "t.description",
      "t.duration_minutes",
      "t.location_kind",
      "t.location_value",
      "t.buffer_before_minutes",
      "t.buffer_after_minutes",
      "t.min_notice_minutes",
      "t.max_days_ahead",
      "t.slot_step_minutes",
      "t.daily_limit",
      "t.questions",
      "t.status",
      "t.public_page",
      "t.owner_user_id",
      "p.full_name as host_name",
      "s.timezone",
      "s.weekly",
      "s.overrides",
      "c.status as conn_status",
      "c.refresh_token_enc",
    ])
    .where("t.organization_id", "=", org);
  q = "slug" in where ? q.where("t.slug", "=", where.slug.toLowerCase().slice(0, 48)) : q.where("t.id", "=", where.id);
  return q.executeTakeFirst();
}

export type LoadedEventType = NonNullable<Awaited<ReturnType<typeof loadEventType>>>;

export function eventTypeRules(t: LoadedEventType, maxWindowDays: number): SlotRules {
  return {
    durationMinutes: t.duration_minutes,
    bufferBeforeMinutes: t.buffer_before_minutes,
    bufferAfterMinutes: t.buffer_after_minutes,
    minNoticeMinutes: t.min_notice_minutes,
    maxDaysAhead: Math.min(t.max_days_ahead, maxWindowDays),
    slotStepMinutes: t.slot_step_minutes,
    dailyLimit: t.daily_limit,
  };
}

/** Reuniões agendadas de quem atende na janela (e os inícios das deste tipo, para o limite por dia). */
async function bookedOf(trx: Tx, org: string, t: LoadedEventType, from: Date, to: Date, ignoreBookingId?: string) {
  let q = trx
    .selectFrom("bookings")
    .select(["id", "event_type_id", "starts_at", "ends_at"])
    .where("organization_id", "=", org)
    .where("host_user_id", "=", t.owner_user_id)
    .where("status", "=", "agendada")
    .where("ends_at", ">", from)
    .where("starts_at", "<", new Date(to.getTime() + DAY_MS));
  if (ignoreBookingId) q = q.where("id", "<>", ignoreBookingId);
  const rows = await q.execute();
  return {
    busy: rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) })),
    typeBookings: rows.filter((r) => r.event_type_id === t.id).map((r) => new Date(r.starts_at)),
  };
}

/** Entrada de `computeSlots`/`isSlotFree` para o tipo, de `now` até o limite de dias. */
export async function eventTypeSlotInputs(
  trx: Tx,
  org: string,
  t: LoadedEventType,
  opts: {
    now: Date;
    maxWindowDays: number;
    googleBusy: (t: LoadedEventType, from: Date, to: Date) => Promise<BusyInterval[]>;
    ignoreBookingId?: string;
  },
): Promise<Parameters<typeof computeSlots>[0]> {
  const rules = eventTypeRules(t, opts.maxWindowDays);
  const from = opts.now;
  const to = new Date(opts.now.getTime() + rules.maxDaysAhead * DAY_MS);
  const [own, google] = await Promise.all([bookedOf(trx, org, t, from, to, opts.ignoreBookingId), opts.googleBusy(t, from, to)]);
  return {
    timezone: t.timezone ?? "America/Sao_Paulo",
    weekly: t.weekly ? readWeekly(t.weekly) : DEFAULT_WEEKLY,
    overrides: readOverrides(t.overrides),
    rules,
    busy: [...own.busy, ...google],
    typeBookings: own.typeBookings,
    now: opts.now,
    from,
    to,
  } as Parameters<typeof computeSlots>[0];
}

/** Uma marcação por vez por pessoa da equipe (duas abas, ou o agente e a página, no mesmo horário). */
export async function lockAgenda(trx: Tx, ownerUserId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`agendar:${ownerUserId}`}))`.execute(trx);
}
