import "server-only";
import {
  AppError,
  computeSlots,
  isSlotFree,
  missingAnswers,
  pickAnswers,
  publicBookingSchema,
  readOverrides,
  readQuestions,
  readWeekly,
  safeEqual,
  uuidSchema,
  type BusyInterval,
  type SlotRules,
} from "@vendzen/core";
import { bookingManageToken, decryptPii } from "@vendzen/core/pii";
import { sql, withOrg, withService, type Tx } from "@vendzen/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { googleClient, integrationSecretKeys } from "../integrations";
import { hit } from "../rate-limit";

/**
 * Página pública de agendamento (Fase 8a, ADR 0032), sem login. A empresa e o tipo vêm do
 * caminho: o slug da empresa é resolvido por service role (precede o tenant) e o resto roda em
 * `withOrg` filtrado por ela. Nada do corpo decide a organização. O link de remarcar/cancelar
 * leva o HMAC do id (sem coluna no banco), conferido em tempo constante.
 */

/** Janela que a página mostra (o tipo pode permitir mais; a página oferece até 60 dias). */
const MAX_WINDOW_DAYS = 60;
/** Limites por IP: ver horários (leve) e marcar (pesado). */
const RATE = { slots: 60, book: 8 } as const;
/** Reuniões futuras por e-mail na mesma empresa (evita lotar a agenda com um robô). */
const MAX_OPEN_PER_EMAIL = 3;
/** Formulário mais rápido que isso é robô. */
const MIN_FILL_MS = 2500;
const GOOGLE_TIMEOUT_MS = 4000;

const DAY_MS = 86_400_000;

export function manageUrl(bookingId: string): string {
  return `${env().APP_URL.replace(/\/$/, "")}/reuniao/${bookingId}?t=${bookingManageToken(integrationSecretKeys(), bookingId)}`;
}

async function rateLimit(kind: keyof typeof RATE, ip: string) {
  const r = await hit(`agendar:${kind}:${ip}`, 600);
  if (r.hits > RATE[kind]) throw new AppError("rate_limited", "Muitas tentativas. Espere alguns minutos e tente de novo.");
}

async function resolveOrg(orgSlug: string) {
  return withService("agendar:resolver-empresa", (trx) =>
    trx.selectFrom("organizations").select(["id", "name", "slug"]).where("slug", "=", orgSlug.toLowerCase().slice(0, 64)).executeTakeFirst(),
  );
}

async function loadType(trx: Tx, org: string, where: { slug: string } | { id: string }) {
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

type LoadedType = NonNullable<Awaited<ReturnType<typeof loadType>>>;

function rulesOf(t: LoadedType): SlotRules {
  return {
    durationMinutes: t.duration_minutes,
    bufferBeforeMinutes: t.buffer_before_minutes,
    bufferAfterMinutes: t.buffer_after_minutes,
    minNoticeMinutes: t.min_notice_minutes,
    maxDaysAhead: Math.min(t.max_days_ahead, MAX_WINDOW_DAYS),
    slotStepMinutes: t.slot_step_minutes,
    dailyLimit: t.daily_limit,
  };
}

/** O que a página mostra do tipo: sem dono, sem token, sem nada interno. */
function publicView(org: { name: string; slug: string }, t: LoadedType) {
  return {
    org: { name: org.name, slug: org.slug },
    type: {
      slug: t.slug,
      name: t.name,
      description: t.description,
      durationMinutes: t.duration_minutes,
      locationKind: t.location_kind,
      // Endereço presencial aparece antes de marcar; link e telefone só no e-mail.
      address: t.location_kind === "presencial" ? t.location_value : null,
      hostName: t.host_name || org.name,
      questions: readQuestions(t.questions),
    },
  };
}

export type PublicBookingPage = ReturnType<typeof publicView>;

/** Página do tipo: null se a empresa ou o tipo não existem (ou estão pausados). */
export async function getPublicType(orgSlug: string, typeSlug: string): Promise<PublicBookingPage | null> {
  const org = await resolveOrg(orgSlug);
  if (!org) return null;
  const t = await withOrg({ orgId: org.id }, (trx, id) => loadType(trx, id, { slug: typeSlug }));
  if (!t || t.status !== "ativo") return null;
  return publicView(org, t);
}

/** Ocupado no Google de quem atende; se o Google falhar, valem só as reuniões do Vendzen. */
async function googleBusy(t: LoadedType, from: Date, to: Date): Promise<BusyInterval[]> {
  const google = googleClient();
  if (!google || t.conn_status !== "ativa" || !t.refresh_token_enc) return [];
  try {
    const work = (async () => {
      const token = await google.refresh(decryptPii(integrationSecretKeys(), t.refresh_token_enc!));
      return google.freeBusy(token.accessToken, from, to);
    })();
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("tempo esgotado")), GOOGLE_TIMEOUT_MS));
    return await Promise.race([work, timeout]);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "livre/ocupado do Google falhou; usando só as reuniões do Vendzen");
    return [];
  }
}

async function busyOf(trx: Tx, org: string, t: LoadedType, from: Date, to: Date, ignoreBookingId?: string) {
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

async function slotInputs(trx: Tx, org: string, t: LoadedType, now: Date, ignoreBookingId?: string) {
  const rules = rulesOf(t);
  const from = now;
  const to = new Date(now.getTime() + rules.maxDaysAhead * DAY_MS);
  const [own, google] = await Promise.all([busyOf(trx, org, t, from, to, ignoreBookingId), googleBusy(t, from, to)]);
  return {
    timezone: t.timezone ?? "America/Sao_Paulo",
    // Sem horários salvos: a semana padrão (seg–sex, 9h–18h) do banco.
    weekly: t.weekly ? readWeekly(t.weekly) : { "1": [["09:00", "18:00"]], "2": [["09:00", "18:00"]], "3": [["09:00", "18:00"]], "4": [["09:00", "18:00"]], "5": [["09:00", "18:00"]] },
    overrides: readOverrides(t.overrides),
    rules,
    busy: [...own.busy, ...google],
    typeBookings: own.typeBookings,
    now,
    from,
    to,
  } as Parameters<typeof computeSlots>[0];
}

/** Horários livres (ISO, UTC) do tipo na janela. */
export async function publicSlots(orgSlug: string, typeSlug: string, ip: string): Promise<string[]> {
  await rateLimit("slots", ip);
  const org = await resolveOrg(orgSlug);
  if (!org) throw new AppError("not_found", "Página de agendamento não encontrada.");
  return withOrg({ orgId: org.id }, async (trx, id) => {
    const t = await loadType(trx, id, { slug: typeSlug });
    if (!t || t.status !== "ativo") throw new AppError("not_found", "Página de agendamento não encontrada.");
    return computeSlots(await slotInputs(trx, id, t, new Date())).map((d) => d.toISOString());
  });
}

export type BookingConfirmation = { id: string; start: string; end: string; manageUrl: string; title: string; hostName: string };

/** Marcar pela página: valida, confere o horário de novo e grava. O worker faz Google, e-mails e CRM. */
export async function createPublicBooking(orgSlug: string, typeSlug: string, body: unknown, ip: string): Promise<BookingConfirmation> {
  await rateLimit("book", ip);
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  // Campo isca e tempo de preenchimento (iguais aos da captação): robô recebe um erro genérico.
  if (typeof raw._hp === "string" && raw._hp.trim()) throw new AppError("bad_request", "Não foi possível agendar.");
  const startedAt = Number(raw._t);
  if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < MIN_FILL_MS) throw new AppError("bad_request", "Não foi possível agendar.");

  const input = publicBookingSchema.parse(raw);
  const org = await resolveOrg(orgSlug);
  if (!org) throw new AppError("not_found", "Página de agendamento não encontrada.");

  return withOrg({ orgId: org.id, actorKind: "system" }, async (trx, id) => {
    const t = await loadType(trx, id, { slug: typeSlug });
    if (!t || t.status !== "ativo") throw new AppError("not_found", "Este tipo de reunião não está aceitando agendamentos.");
    const questions = readQuestions(t.questions);
    const missing = missingAnswers(questions, input.answers);
    if (missing.length) throw new AppError("validation_failed", `Responda: ${missing.join(", ")}.`);

    // Uma marcação por vez por pessoa da equipe: duas abas no mesmo horário não passam juntas.
    await sql`select pg_advisory_xact_lock(hashtext(${`agendar:${t.owner_user_id}`}))`.execute(trx);
    const open = await trx
      .selectFrom("bookings")
      .select(sql<number>`count(*)::int`.as("n"))
      .where("organization_id", "=", id)
      .where("status", "=", "agendada")
      .where("starts_at", ">", new Date())
      .where(sql<boolean>`lower(invitee_email) = ${input.email}`)
      .executeTakeFirstOrThrow();
    if (open.n >= MAX_OPEN_PER_EMAIL) throw new AppError("conflict", "Você já tem reuniões marcadas com a gente. Use o link do e-mail para remarcar.");

    const start = new Date(input.start);
    if (!isSlotFree(start, await slotInputs(trx, id, t, new Date()))) {
      throw new AppError("conflict", "Esse horário acabou de ser ocupado. Escolha outro.");
    }
    const end = new Date(start.getTime() + t.duration_minutes * 60_000);
    const row = await trx
      .insertInto("bookings")
      .values({
        organization_id: id,
        event_type_id: t.id,
        starts_at: start,
        ends_at: end,
        invitee_name: input.name,
        invitee_email: input.email,
        invitee_phone: input.phone || null,
        invitee_timezone: input.timezone,
        answers: JSON.stringify(pickAnswers(questions, input.answers)),
        source: "pagina",
      })
      .returning(["id", "title"])
      .executeTakeFirstOrThrow();
    return { id: row.id, start: start.toISOString(), end: end.toISOString(), manageUrl: manageUrl(row.id), title: row.title, hostName: t.host_name || org.name };
  });
}

// ---------------------------------------------------------------------------
// Remarcar e cancelar pelo link do e-mail
// ---------------------------------------------------------------------------

function tokenOk(bookingId: string, token: string | null | undefined): boolean {
  return Boolean(token) && safeEqual(String(token), bookingManageToken(integrationSecretKeys(), bookingId));
}

/** Acha a reunião pelo link (id + token). O token é conferido antes de qualquer leitura do tenant. */
async function managed(bookingId: string, token: string | null | undefined) {
  const id = uuidSchema.safeParse(bookingId);
  if (!id.success || !tokenOk(id.data, token)) return null;
  const ref = await withService("agendar:link-da-reuniao", (trx) =>
    trx.selectFrom("bookings").select(["organization_id"]).where("id", "=", id.data).executeTakeFirst(),
  );
  if (!ref) return null;
  return { id: id.data, orgId: ref.organization_id };
}

export async function getManagedBooking(bookingId: string, token: string | null | undefined) {
  const m = await managed(bookingId, token);
  if (!m) return null;
  return withOrg({ orgId: m.orgId }, async (trx, org) => {
    const b = await trx
      .selectFrom("bookings as b")
      .innerJoin("organizations as o", "o.id", "b.organization_id")
      .innerJoin("booking_event_types as t", (j) => j.onRef("t.organization_id", "=", "b.organization_id").onRef("t.id", "=", "b.event_type_id"))
      .leftJoin("profiles as p", "p.id", "b.host_user_id")
      .select([
        "b.id",
        "b.title",
        "b.status",
        "b.starts_at",
        "b.ends_at",
        "b.invitee_name",
        "b.invitee_timezone",
        "b.location_kind",
        "b.meet_url",
        "b.cancel_reason",
        "t.status as type_status",
        "o.name as org_name",
        "p.full_name as host_name",
      ])
      .where("b.organization_id", "=", org)
      .where("b.id", "=", m.id)
      .executeTakeFirst();
    if (!b) return null;
    const changeable = b.status === "agendada" && new Date(b.starts_at).getTime() > Date.now();
    return {
      id: b.id,
      title: b.title,
      status: b.status,
      start: new Date(b.starts_at).toISOString(),
      end: new Date(b.ends_at).toISOString(),
      inviteeName: b.invitee_name,
      inviteeTimezone: b.invitee_timezone,
      locationKind: b.location_kind,
      meetUrl: b.meet_url,
      orgName: b.org_name,
      hostName: b.host_name || b.org_name,
      changeable,
      reschedulable: changeable && b.type_status === "ativo",
    };
  });
}

export type ManagedBooking = NonNullable<Awaited<ReturnType<typeof getManagedBooking>>>;

async function managedType(trx: Tx, org: string, bookingId: string) {
  const b = await trx
    .selectFrom("bookings")
    .select(["event_type_id", "status", "starts_at"])
    .where("organization_id", "=", org)
    .where("id", "=", bookingId)
    .executeTakeFirst();
  if (!b || b.status !== "agendada" || new Date(b.starts_at).getTime() <= Date.now()) {
    throw new AppError("conflict", "Esta reunião não pode mais ser alterada por aqui. Fale com a empresa.");
  }
  const t = await loadType(trx, org, { id: b.event_type_id });
  if (!t) throw new AppError("not_found");
  return t;
}

export async function managedSlots(bookingId: string, token: string | null, ip: string): Promise<string[]> {
  await rateLimit("slots", ip);
  const m = await managed(bookingId, token);
  if (!m) throw new AppError("not_found", "Link inválido.");
  return withOrg({ orgId: m.orgId }, async (trx, org) => {
    const t = await managedType(trx, org, m.id);
    return computeSlots(await slotInputs(trx, org, t, new Date(), m.id)).map((d) => d.toISOString());
  });
}

export async function rescheduleManaged(bookingId: string, token: string | null, startIso: unknown, ip: string) {
  await rateLimit("book", ip);
  const m = await managed(bookingId, token);
  if (!m) throw new AppError("not_found", "Link inválido.");
  const start = new Date(String(startIso));
  if (Number.isNaN(start.getTime())) throw new AppError("validation_failed", "Horário inválido.");
  await withOrg({ orgId: m.orgId, actorKind: "system" }, async (trx, org) => {
    const t = await managedType(trx, org, m.id);
    if (t.status !== "ativo") throw new AppError("conflict", "Este tipo de reunião não está aceitando novos horários. Fale com a empresa.");
    await sql`select pg_advisory_xact_lock(hashtext(${`agendar:${t.owner_user_id}`}))`.execute(trx);
    if (!isSlotFree(start, await slotInputs(trx, org, t, new Date(), m.id))) throw new AppError("conflict", "Esse horário acabou de ser ocupado. Escolha outro.");
    await trx
      .updateTable("bookings")
      .set({ starts_at: start, ends_at: new Date(start.getTime() + t.duration_minutes * 60_000) })
      .where("organization_id", "=", org)
      .where("id", "=", m.id)
      .where("status", "=", "agendada")
      .execute();
  });
}

export async function cancelManaged(bookingId: string, token: string | null, reason: unknown, ip: string) {
  await rateLimit("book", ip);
  const m = await managed(bookingId, token);
  if (!m) throw new AppError("not_found", "Link inválido.");
  const text = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  await withOrg({ orgId: m.orgId, actorKind: "system" }, async (trx, org) => {
    await managedType(trx, org, m.id);
    await trx
      .updateTable("bookings")
      .set({ status: "cancelada", cancel_reason: text || null, cancelled_by: "convidado" })
      .where("organization_id", "=", org)
      .where("id", "=", m.id)
      .where("status", "=", "agendada")
      .execute();
  });
}
