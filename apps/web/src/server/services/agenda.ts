import "server-only";
import {
  AppError,
  can,
  eventTypeSchema,
  hmacHex,
  localDateTimeToUtc,
  parseIntervalsText,
  parseOverridesText,
  readOverrides,
  readQuestions,
  readWeekly,
  safeEqual,
  scheduleSchema,
  uuidSchema,
  WEEKDAY_LABELS,
  type WeeklyHours,
} from "@vendzen/core";
import { decryptPii, encryptPii } from "@vendzen/core/pii";
import { sql } from "@vendzen/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { assertCan, db, type RequestCtx } from "../context";
import { googleClient, integrationSecretKeys } from "../integrations";
import { asOrg, notFound, pg } from "./crm-common";

/**
 * Agenda da equipe (Fase 8a, ADR 0032). Tudo por `withUser` (a RLS decide quem vê e mexe):
 * a própria agenda para atendente+, todas para o gerente; leitor vê as reuniões dos contatos que
 * já vê. O token do Google só passa por `asOrg`, depois de conferir que a conexão é da pessoa.
 */

export const DEFAULT_TIMEZONE = "America/Sao_Paulo";

const canManage = (ctx: RequestCtx) => can(ctx.role, "calendar.manage");

/** De quem é a agenda pedida: a própria, ou outra pessoa se for gerente. */
function agendaOwner(ctx: RequestCtx, userId: string | undefined | null): string {
  if (!userId || userId === ctx.userId) return ctx.userId;
  if (!canManage(ctx)) throw new AppError("forbidden");
  return uuidSchema.parse(userId);
}

// ---------------------------------------------------------------------------
// Reuniões
// ---------------------------------------------------------------------------

export async function listBookings(ctx: RequestCtx, opts: { from: Date; to: Date; hostId?: string | null }) {
  assertCan(ctx, "calendar.view");
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("bookings as b")
      .innerJoin("booking_event_types as t", (j) => j.onRef("t.organization_id", "=", "b.organization_id").onRef("t.id", "=", "b.event_type_id"))
      .leftJoin("profiles as p", "p.id", "b.host_user_id")
      .leftJoin("contacts as c", (j) => j.onRef("c.organization_id", "=", "b.organization_id").onRef("c.id", "=", "b.contact_id"))
      .select([
        "b.id",
        "b.starts_at",
        "b.ends_at",
        "b.status",
        "b.title",
        "b.invitee_name",
        "b.invitee_timezone",
        "b.location_kind",
        "b.meet_url",
        "b.google_status",
        "b.source",
        "b.host_user_id",
        "b.contact_id",
        "c.name as contact_name",
        "p.full_name as host_name",
        "p.email as host_email",
        "t.name as type_name",
      ])
      .where("b.organization_id", "=", ctx.orgId)
      .where("b.starts_at", ">=", opts.from)
      .where("b.starts_at", "<", opts.to);
    if (opts.hostId) q = q.where("b.host_user_id", "=", uuidSchema.parse(opts.hostId));
    return q.orderBy("b.starts_at").limit(500).execute();
  });
}

export type BookingRow = Awaited<ReturnType<typeof listBookings>>[number];

/** Reuniões de um contato (card na ficha do contato, Fase 8b): as próximas primeiro, depois as passadas. */
export async function listContactBookings(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "calendar.view");
  const cid = uuidSchema.parse(contactId);
  return db(ctx, (trx) =>
    trx
      .selectFrom("bookings as b")
      .leftJoin("profiles as p", "p.id", "b.host_user_id")
      .select(["b.id", "b.starts_at", "b.status", "b.title", "b.source", "b.meet_url", "p.full_name as host_name"])
      .where("b.organization_id", "=", ctx.orgId)
      .where("b.contact_id", "=", cid)
      .orderBy(sql`b.starts_at < now()`)
      .orderBy(sql`case when b.starts_at >= now() then b.starts_at end`)
      .orderBy("b.starts_at", "desc")
      .limit(10)
      .execute(),
  );
}

export async function getBooking(ctx: RequestCtx, id: string) {
  assertCan(ctx, "calendar.view");
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("bookings as b")
      .innerJoin("booking_event_types as t", (j) => j.onRef("t.organization_id", "=", "b.organization_id").onRef("t.id", "=", "b.event_type_id"))
      .leftJoin("profiles as p", "p.id", "b.host_user_id")
      .leftJoin("contacts as c", (j) => j.onRef("c.organization_id", "=", "b.organization_id").onRef("c.id", "=", "b.contact_id"))
      .leftJoin("leads as l", (j) => j.onRef("l.organization_id", "=", "b.organization_id").onRef("l.id", "=", "b.lead_id"))
      .select([
        "b.id",
        "b.starts_at",
        "b.ends_at",
        "b.status",
        "b.title",
        "b.invitee_name",
        "b.invitee_email",
        "b.invitee_phone",
        "b.invitee_timezone",
        "b.answers",
        "b.location_kind",
        "b.location_value",
        "b.meet_url",
        "b.google_status",
        "b.google_error",
        "b.source",
        "b.cancel_reason",
        "b.cancelled_by",
        "b.cancelled_at",
        "b.reschedule_count",
        "b.confirmed_at",
        "b.created_at",
        "b.host_user_id",
        "b.contact_id",
        "b.lead_id",
        "t.questions",
        "t.name as type_name",
        "c.name as contact_name",
        "l.title as lead_title",
        "p.full_name as host_name",
        "p.email as host_email",
      ])
      .where("b.organization_id", "=", ctx.orgId)
      .where("b.id", "=", uuidSchema.parse(id))
      .executeTakeFirst(),
  );
  if (!row) notFound("Reunião");
  const given = (row.answers ?? {}) as Record<string, unknown>;
  const answers = readQuestions(row.questions)
    .map((q) => ({ label: q.label, value: typeof given[q.key] === "string" ? (given[q.key] as string) : "" }))
    .filter((a) => a.value.trim());
  const canEdit = row.host_user_id === ctx.userId ? can(ctx.role, "calendar.own") : canManage(ctx);
  return { ...row, answers, canEdit, ended: new Date(row.ends_at).getTime() < Date.now() };
}

export type BookingDetail = Awaited<ReturnType<typeof getBooking>>;

async function updateOpenBooking(ctx: RequestCtx, id: string, set: Record<string, unknown>) {
  assertCan(ctx, "calendar.own");
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("bookings")
        .set(set)
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(id))
        .where("status", "=", "agendada")
        .returning("id")
        .executeTakeFirst(),
    ),
  );
  if (!r) throw new AppError("not_found", "Reunião não encontrada ou já encerrada.");
}

export async function cancelBooking(ctx: RequestCtx, id: string, reason: string) {
  const text = reason.trim().slice(0, 500);
  if (!text) throw new AppError("validation_failed", "Diga o motivo: ele vai no e-mail para a pessoa.");
  await updateOpenBooking(ctx, id, { status: "cancelada", cancel_reason: text, cancelled_by: "equipe" });
}

export async function setBookingOutcome(ctx: RequestCtx, id: string, outcome: "realizada" | "nao_compareceu") {
  await updateOpenBooking(ctx, id, { status: outcome });
}

/** Fase 12b: a equipe confirma a presença (o cliente confirmou por telefone, por exemplo). */
export async function confirmBooking(ctx: RequestCtx, id: string, confirmed: boolean) {
  await updateOpenBooking(ctx, id, { confirmed_at: confirmed ? new Date() : null });
}

/** Remarcar pela equipe: data e hora no fuso escolhido; mantém a duração. O banco recusa horário dobrado. */
export async function rescheduleBooking(ctx: RequestCtx, id: string, input: { date: string; time: string; timezone: string }) {
  const b = await getBooking(ctx, id);
  if (!b.canEdit) throw new AppError("forbidden");
  const start = localDateTimeToUtc(input.date, input.time, input.timezone);
  if (!start) throw new AppError("validation_failed", "Data ou hora inválida.");
  if (start.getTime() < Date.now()) throw new AppError("validation_failed", "Escolha um horário no futuro.");
  const duration = new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime();
  await updateOpenBooking(ctx, id, { starts_at: start, ends_at: new Date(start.getTime() + duration) });
}

// ---------------------------------------------------------------------------
// Tipos de reunião
// ---------------------------------------------------------------------------

export async function listEventTypes(ctx: RequestCtx, opts: { ownerId?: string | null } = {}) {
  assertCan(ctx, "calendar.view");
  return db(ctx, (trx) => {
    let q = trx
      .selectFrom("booking_event_types as t")
      .leftJoin("profiles as p", "p.id", "t.owner_user_id")
      .leftJoin("stages as s", (j) => j.onRef("s.organization_id", "=", "t.organization_id").onRef("s.id", "=", "t.stage_id"))
      .selectAll("t")
      .select(["p.full_name as owner_name", "p.email as owner_email", "s.name as stage_name"])
      .where("t.organization_id", "=", ctx.orgId);
    if (opts.ownerId) q = q.where("t.owner_user_id", "=", uuidSchema.parse(opts.ownerId));
    return q.orderBy("t.name").execute();
  });
}

export type EventTypeRow = Awaited<ReturnType<typeof listEventTypes>>[number];

function eventTypeValues(data: ReturnType<typeof eventTypeSchema.parse>) {
  // Quem atende não vai junto: decide `agendaOwner` (só o gerente escolhe outra pessoa).
  const values: Omit<typeof data, "questions" | "owner_user_id"> & { owner_user_id?: string; questions: string } = { ...data, questions: JSON.stringify(data.questions) };
  delete values.owner_user_id;
  return values;
}

export async function createEventType(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "calendar.own");
  const data = eventTypeSchema.parse(input);
  const owner = agendaOwner(ctx, data.owner_user_id);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("booking_event_types")
        .values({ organization_id: ctx.orgId, owner_user_id: owner, created_by: ctx.userId, ...eventTypeValues(data) })
        .returning(["id", "slug"])
        .executeTakeFirstOrThrow(),
    ),
  );
}

export async function updateEventType(ctx: RequestCtx, id: string, input: unknown) {
  assertCan(ctx, "calendar.own");
  const data = eventTypeSchema.parse(input);
  const set = {
    ...eventTypeValues(data),
    ...(data.owner_user_id && canManage(ctx) ? { owner_user_id: uuidSchema.parse(data.owner_user_id) } : {}),
  };
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("booking_event_types")
        .set(set)
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(id))
        .returning("id")
        .executeTakeFirst(),
    ),
  );
  if (!r) notFound("Tipo de reunião");
}

export async function setEventTypeStatus(ctx: RequestCtx, id: string, status: "ativo" | "pausado") {
  assertCan(ctx, "calendar.own");
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("booking_event_types")
        .set({ status })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", uuidSchema.parse(id))
        .returning("id")
        .executeTakeFirst(),
    ),
  );
  if (!r) notFound("Tipo de reunião");
}

export async function deleteEventType(ctx: RequestCtx, id: string) {
  assertCan(ctx, "calendar.own");
  const r = await pg(
    db(ctx, (trx) =>
      trx.deleteFrom("booking_event_types").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst(),
    ),
  );
  if (Number(r.numDeletedRows) === 0) notFound("Tipo de reunião");
}

// ---------------------------------------------------------------------------
// Horários
// ---------------------------------------------------------------------------

export async function getSchedule(ctx: RequestCtx, userId?: string | null) {
  assertCan(ctx, "calendar.own");
  const owner = agendaOwner(ctx, userId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("availability_schedules")
      .select(["timezone", "weekly", "overrides", "updated_at"])
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", owner)
      .executeTakeFirst(),
  );
  return {
    userId: owner,
    exists: Boolean(row),
    timezone: row?.timezone ?? DEFAULT_TIMEZONE,
    weekly: row ? readWeekly(row.weekly) : DEFAULT_WEEKLY,
    overrides: row ? readOverrides(row.overrides) : [],
  };
}

export const DEFAULT_WEEKLY: WeeklyHours = {
  "1": [["09:00", "18:00"]],
  "2": [["09:00", "18:00"]],
  "3": [["09:00", "18:00"]],
  "4": [["09:00", "18:00"]],
  "5": [["09:00", "18:00"]],
};

/** Salva a partir do formulário em texto (um campo por dia + exceções, uma por linha). */
export async function saveSchedule(ctx: RequestCtx, userId: string | null | undefined, form: { timezone: string; days: string[]; overrides: string }) {
  assertCan(ctx, "calendar.own");
  const owner = agendaOwner(ctx, userId);
  const weekly: WeeklyHours = {};
  form.days.forEach((text, day) => {
    const list = parseIntervalsText(text);
    if (!list) throw new AppError("validation_failed", `${WEEKDAY_LABELS[day]}: use o formato 09:00-12:00, 14:00-18:00 (vazio = não atende).`);
    if (list.length) weekly[String(day) as keyof WeeklyHours] = list;
  });
  const ov = parseOverridesText(form.overrides);
  if (!ov.ok) throw new AppError("validation_failed", `Exceção “${ov.line}”: use 2026-12-25: folga ou 24/12/2026: 09:00-12:00.`);
  const data = scheduleSchema.parse({ timezone: form.timezone, weekly, overrides: ov.overrides });
  const values = { timezone: data.timezone, weekly: JSON.stringify(data.weekly), overrides: JSON.stringify(data.overrides) };
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("availability_schedules")
        .values({ organization_id: ctx.orgId, user_id: owner, ...values })
        .onConflict((oc) => oc.columns(["organization_id", "user_id"]).doUpdateSet(values))
        .execute(),
    ),
  );
}

// ---------------------------------------------------------------------------
// Conta Google
// ---------------------------------------------------------------------------

export async function getGoogleConnection(ctx: RequestCtx, userId?: string | null) {
  assertCan(ctx, "calendar.own");
  const owner = agendaOwner(ctx, userId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("calendar_connections")
      .select(["id", "account_email", "status", "last_error", "last_checked_at", "created_at", "scopes"])
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", owner)
      .where("provider", "=", "google")
      .executeTakeFirst(),
  );
  return { configured: (await googleClient()) !== null, connection: row ?? null };
}

const STATE_TTL_MS = 10 * 60_000;

/** `state` do OAuth: amarra a volta a esta pessoa e empresa, assinado e com validade de 10 min. */
export function googleOAuthState(ctx: RequestCtx, now = Date.now()): string {
  const body = `${ctx.orgId}.${ctx.userId}.${now + STATE_TTL_MS}`;
  return `${body}.${hmacHex(env().APP_SECRET, `google-oauth:${body}`)}`;
}

export function checkGoogleOAuthState(ctx: RequestCtx, state: string | null, now = Date.now()): boolean {
  const parts = (state ?? "").split(".");
  if (parts.length !== 4) return false;
  const [org, user, exp, sig] = parts as [string, string, string, string];
  const body = `${org}.${user}.${exp}`;
  return safeEqual(sig, hmacHex(env().APP_SECRET, `google-oauth:${body}`)) && org === ctx.orgId && user === ctx.userId && Number(exp) > now;
}

/** Volta do consentimento: troca o código e guarda o refresh token cifrado (só servidor). */
export async function saveGoogleConnection(ctx: RequestCtx, code: string, redirectUri: string) {
  assertCan(ctx, "calendar.own");
  const google = await googleClient();
  if (!google) throw new AppError("bad_request", "O Google não está configurado nesta instalação.");
  const t = await google.exchangeCode(code, redirectUri);
  if (!t.refreshToken) throw new AppError("bad_request", "O Google não mandou o acesso contínuo. Desconecte o Vendzen na sua conta Google e tente de novo.");
  if (!t.email) throw new AppError("bad_request", "Não foi possível ler o e-mail da conta Google.");
  const missing = ["calendar.events", "calendar.freebusy"].filter((s) => !t.scopes.some((x) => x.endsWith(s)));
  if (missing.length) throw new AppError("bad_request", "Marque as permissões da agenda na tela do Google para o Vendzen criar as reuniões.");
  const values = {
    account_email: t.email,
    refresh_token_enc: encryptPii(integrationSecretKeys(), t.refreshToken),
    scopes: t.scopes,
    status: "ativa" as const,
    last_error: null,
    last_checked_at: new Date(),
  };
  await asOrg(ctx, (trx, org) =>
    trx
      .insertInto("calendar_connections")
      .values({ organization_id: org, user_id: ctx.userId, provider: "google", ...values })
      .onConflict((oc) => oc.columns(["organization_id", "user_id", "provider"]).doUpdateSet(values))
      .execute(),
  );
}

/** Desconectar: avisa o Google (sem travar se ele falhar) e apaga a conexão. */
export async function disconnectGoogle(ctx: RequestCtx, userId?: string | null) {
  assertCan(ctx, "calendar.own");
  const owner = agendaOwner(ctx, userId);
  // A RLS confirma que a pessoa vê essa conexão antes de o servidor ler o token.
  const visible = await getGoogleConnection(ctx, owner);
  if (!visible.connection) return;
  const enc = await asOrg(ctx, (trx, org) =>
    trx.selectFrom("calendar_connections").select("refresh_token_enc").where("organization_id", "=", org).where("id", "=", visible.connection!.id).executeTakeFirst(),
  );
  const google = await googleClient();
  if (google && enc) {
    await google.revoke(decryptPii(integrationSecretKeys(), enc.refresh_token_enc)).catch((e: unknown) => {
      logger.warn({ err: (e as Error).message }, "Google não confirmou a desconexão");
    });
  }
  await asOrg(ctx, (trx, org) => trx.deleteFrom("calendar_connections").where("organization_id", "=", org).where("id", "=", visible.connection!.id).execute());
}

/** Etapas abertas para "ao agendar, o lead vai para…" (valor = funil:etapa). */
export async function listBookingStageOptions(ctx: RequestCtx) {
  assertCan(ctx, "calendar.own");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("stages as s")
      .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
      .select(["s.id", "s.pipeline_id", "s.name", "p.name as pipeline_name"])
      .where("s.organization_id", "=", ctx.orgId)
      .where("p.archived_at", "is", null)
      .where("s.is_won", "=", false)
      .where("s.is_lost", "=", false)
      .orderBy("p.position")
      .orderBy("s.position")
      .execute(),
  );
  return rows.map((r) => ({ value: `${r.pipeline_id}:${r.id}`, label: `${r.pipeline_name} › ${r.name}` }));
}

/** Endereço público do tipo de reunião: /agendar/{empresa}/{tipo}. */
export async function publicBookingBase(ctx: RequestCtx): Promise<string> {
  const org = await db(ctx, (trx) => trx.selectFrom("organizations").select("slug").where("id", "=", ctx.orgId).executeTakeFirstOrThrow());
  return `${env().APP_URL.replace(/\/$/, "")}/agendar/${org.slug}`;
}
