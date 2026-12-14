import { GoogleError, type GoogleCalendarClient, type GoogleEventInput } from "@vendzen/channels";
import {
  bookingLocationLine,
  bookingManageAction,
  bookingWhatsappText,
  buildIcs,
  hostEmail,
  inviteeEmail,
  normalizePhone,
  rankForTop,
  readQuestions,
  type BookingLocationKind,
  type BookingMailData,
  type BookingNoticeKind,
} from "@vendzen/core";
import { bookingManageToken, decryptPii } from "@vendzen/core/pii";
import { sql, withOrg, type Job, type Tx } from "@vendzen/db";
import { googleClient, integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { sendMail } from "../mail";
import { findContact } from "./capture";
import { queueWhatsappToContact } from "./outbound";
import { payloadOf, PermanentError } from "./shared";

/**
 * `booking.sync` (Fase 8a, ADR 0032): deixa o Google igual à reunião e manda o aviso pendente.
 *
 * 0. CRM (reunião nova sem contato): acha o contato por telefone/e-mail (sem duplicar, igual à
 *    captação) ou cria; com etapa no tipo, move o lead aberto do contato naquele funil ou cria um.
 * 1. Google: agendada → cria/atualiza o evento (com a sala do Meet); cancelada → apaga. O id do
 *    evento é fixo pela reunião, então repetir o job não duplica nada. Sem Google conectado, a
 *    reunião segue sem Meet (`sem_google`). Erro passageiro tenta de novo (o e-mail espera o link
 *    do Meet); na última tentativa, ou com acesso revogado, segue sem o Google (`erro`).
 * 2. Avisos: e-mail ao convidado (com o .ics de mesmo UID do evento) e a quem atende; limpa o
 *    `notify_pending` no mesmo commit. Uma trava por reunião: dois jobs não mandam dois e-mails.
 */

type Loaded = NonNullable<Awaited<ReturnType<typeof loadBooking>>>;

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export function manageUrlFor(bookingId: string): string {
  return `${appUrl()}/reuniao/${bookingId}?t=${bookingManageToken(integrationSecretKeys(), bookingId)}`;
}

async function lock(trx: Tx, bookingId: string) {
  await sql`select pg_advisory_xact_lock(hashtext(${`booking.sync:${bookingId}`}))`.execute(trx);
}

async function loadBooking(trx: Tx, org: string, id: string) {
  return trx
    .selectFrom("bookings as b")
    .innerJoin("booking_event_types as t", (j) => j.onRef("t.organization_id", "=", "b.organization_id").onRef("t.id", "=", "b.event_type_id"))
    .innerJoin("organizations as o", "o.id", "b.organization_id")
    .leftJoin("profiles as p", "p.id", "b.host_user_id")
    .leftJoin("calendar_connections as c", (j) =>
      j.onRef("c.organization_id", "=", "b.organization_id").onRef("c.user_id", "=", "b.host_user_id").on("c.provider", "=", "google"),
    )
    .select([
      "b.id",
      "b.status",
      "b.starts_at",
      "b.ends_at",
      "b.invitee_name",
      "b.invitee_email",
      "b.invitee_phone",
      "b.invitee_timezone",
      "b.confirmed_at",
      "b.answers",
      "b.title",
      "b.location_kind",
      "b.location_value",
      "b.meet_url",
      "b.google_event_id",
      "b.google_ical_uid",
      "b.google_status",
      "b.notify_pending",
      "b.cancel_reason",
      "b.reschedule_count",
      "b.contact_id",
      "t.questions",
      "t.email_note",
      "t.whatsapp_notices",
      "t.remind_day_before",
      "t.remind_hour_before",
      "t.public_page",
      "o.name as org_name",
      "p.full_name as host_name",
      "p.email as host_email",
      "c.id as conn_id",
      "c.status as conn_status",
      "c.refresh_token_enc",
      "c.account_email",
    ])
    .where("b.organization_id", "=", org)
    .where("b.id", "=", id)
    .executeTakeFirst();
}

// Token de acesso em memória (vale ~1 h). A chave inclui o refresh token cifrado: reconectar troca.
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

async function accessToken(google: GoogleCalendarClient, b: Loaded): Promise<string> {
  const key = `${b.conn_id}|${b.refresh_token_enc}`;
  const cached = accessTokens.get(key);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
  const refresh = decryptPii(integrationSecretKeys(), b.refresh_token_enc!);
  const t = await google.refresh(refresh);
  accessTokens.set(key, { token: t.accessToken, expiresAt: t.expiresAt.getTime() });
  return t.accessToken;
}

function answersOf(b: Pick<Loaded, "questions" | "answers">): { label: string; value: string }[] {
  const given = (b.answers && typeof b.answers === "object" ? b.answers : {}) as Record<string, unknown>;
  return readQuestions(b.questions)
    .map((q) => ({ label: q.label, value: typeof given[q.key] === "string" ? (given[q.key] as string).trim() : "" }))
    .filter((a) => a.value);
}

function eventInput(b: Loaded): GoogleEventInput {
  const kind = b.location_kind as BookingLocationKind;
  const lines = [
    `Reunião com ${b.invitee_name}${b.invitee_phone ? ` · WhatsApp ${b.invitee_phone}` : ""}`,
    ...answersOf(b).map((a) => `${a.label}: ${a.value}`),
    "",
    `${b.public_page ? "Remarcar ou cancelar" : "Cancelar (outro horário pelo WhatsApp)"}: ${manageUrlFor(b.id)}`,
  ];
  return {
    bookingId: b.id,
    title: `${b.title} · ${b.invitee_name}`.slice(0, 200),
    description: lines.join("\n"),
    start: new Date(b.starts_at),
    end: new Date(b.ends_at),
    timezone: b.invitee_timezone,
    attendee: b.invitee_email ? { email: b.invitee_email, name: b.invitee_name } : null,
    meet: kind === "google_meet",
    location: kind === "google_meet" ? null : bookingLocationLine({ locationKind: kind, locationValue: b.location_value, meetUrl: null }),
  };
}

type GoogleOutcome = { google_status: "ok" | "sem_google" | "erro"; google_error: string | null };

async function syncGoogle(job: Job, orgId: string, id: string): Promise<void> {
  // Credencial lida antes da transação (outra conexão; cache de 60 s).
  const google = await googleClient();
  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    await lock(trx, id);
    const b = await loadBooking(trx, org, id);
    if (!b || (b.status !== "agendada" && b.status !== "cancelada")) return;
    if (b.status === "cancelada" && !b.google_event_id) return;

    if (!google || !b.conn_id || b.conn_status !== "ativa") {
      if (b.status === "agendada" && b.google_status !== "sem_google") {
        await trx.updateTable("bookings").set({ google_status: "sem_google", google_error: null }).where("organization_id", "=", org).where("id", "=", id).execute();
      }
      return;
    }

    let outcome: GoogleOutcome;
    try {
      const token = await accessToken(google, b);
      if (b.status === "cancelada") {
        await google.deleteEvent(token, b.google_event_id!);
        return;
      }
      const ev = await google.upsertEvent(token, eventInput(b));
      await trx
        .updateTable("bookings")
        .set({
          google_event_id: ev.id,
          google_ical_uid: ev.iCalUID,
          meet_url: b.location_kind === "google_meet" ? (ev.meetUrl ?? b.meet_url) : null,
          google_status: "ok",
          google_error: null,
        })
        .where("organization_id", "=", org)
        .where("id", "=", id)
        .execute();
      await trx.updateTable("calendar_connections").set({ last_checked_at: new Date(), last_error: null }).where("organization_id", "=", org).where("id", "=", b.conn_id).execute();
      return;
    } catch (e) {
      if (!(e instanceof GoogleError)) throw e;
      const last = job.attempts >= job.max_attempts;
      if (e.retryable && !last) throw e; // tenta de novo; o aviso espera o link do Meet
      outcome = { google_status: "erro", google_error: e.message.slice(0, 500) };
      if (e.revoked) {
        await trx
          .updateTable("calendar_connections")
          .set({ status: "erro", last_error: "O acesso ao Google foi revogado ou expirou. Conecte de novo.", last_checked_at: new Date() })
          .where("organization_id", "=", org)
          .where("id", "=", b.conn_id)
          .execute();
      }
      logger.warn({ booking_id: id, status: e.status, revoked: e.revoked }, "Google Agenda falhou; a reunião segue sem o Google");
    }
    if (b.status === "agendada") {
      await trx.updateTable("bookings").set(outcome).where("organization_id", "=", org).where("id", "=", id).execute();
    }
  });
}

function mailData(b: Loaded): BookingMailData {
  return {
    inviteeName: b.invitee_name,
    hostName: b.host_name || b.host_email || "a equipe",
    orgName: b.org_name,
    title: b.title,
    start: new Date(b.starts_at),
    end: new Date(b.ends_at),
    timezone: b.invitee_timezone,
    locationKind: b.location_kind as BookingLocationKind,
    locationValue: b.location_value,
    meetUrl: b.meet_url,
    manageUrl: b.status === "agendada" ? manageUrlFor(b.id) : null,
    rescheduleByChat: !b.public_page,
    note: b.email_note,
    cancelReason: b.cancel_reason,
    confirmed: !!b.confirmed_at,
  };
}

async function sendNotices(orgId: string, id: string): Promise<void> {
  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    await lock(trx, id);
    const b = await loadBooking(trx, org, id);
    const kind = b?.notify_pending;
    if (!b || !kind) return;
    const clear = () =>
      trx.updateTable("bookings").set({ notify_pending: null }).where("organization_id", "=", org).where("id", "=", id).where("notify_pending", "=", kind).execute();
    if (new Date(b.ends_at).getTime() < Date.now()) return void (await clear());

    const d = mailData(b);
    const cancel = kind === "cancelamento";
    const organizerEmail = b.account_email || b.host_email || "";
    const ics = (attendee: { name: string; email: string }) =>
      organizerEmail
        ? {
            method: cancel ? ("CANCEL" as const) : ("REQUEST" as const),
            content: buildIcs({
              uid: b.google_ical_uid || `${b.id}@vendzen`,
              sequence: b.reschedule_count + (cancel ? 1 : 0),
              method: cancel ? "CANCEL" : "REQUEST",
              start: d.start,
              end: d.end,
              title: `${b.title} · ${b.org_name}`,
              description: inviteeEmail(kind, d).text,
              location: bookingLocationLine(d),
              organizerName: d.hostName,
              organizerEmail,
              attendeeName: attendee.name,
              attendeeEmail: attendee.email,
            }),
          }
        : null;

    // Convidado primeiro: se falhar, o job tenta de novo e nada foi mandado.
    if (b.invitee_email) {
      const m = inviteeEmail(kind, d);
      await sendMail({
        to: b.invitee_email,
        subject: m.subject,
        text: m.text,
        replyTo: b.host_email,
        action: d.manageUrl ? { label: bookingManageAction(d), url: d.manageUrl } : undefined,
        ics: ics({ name: b.invitee_name, email: b.invitee_email }),
      });
    }
    if (b.host_email) {
      const m = hostEmail(kind, {
        ...d,
        inviteeEmail: b.invitee_email,
        inviteePhone: b.invitee_phone,
        answers: answersOf(b),
        bookingUrl: `${appUrl()}/agenda/reuniao/${b.id}`,
      });
      // Quem tem o Google conectado já recebe o evento lá; sem Google, vai o convite por e-mail.
      const hostIcs = b.google_status === "ok" ? null : ics({ name: b.invitee_name, email: b.invitee_email || b.host_email });
      await sendMail({ to: b.host_email, subject: m.subject, text: m.text, ics: hostIcs }).catch((e: unknown) => {
        // O aviso do convidado já foi: não repete tudo por causa do aviso interno.
        logger.warn({ booking_id: id, err: (e as Error).message }, "aviso da reunião para quem atende não foi");
      });
    }
    // WhatsApp (Fase 8b): entra na fila no mesmo commit que limpa o aviso, então não repete.
    if (b.whatsapp_notices) await whatsappNotice(trx, org, b, kind, d);
    await clear();
  });
}

async function whatsappNotice(trx: Tx, org: string, b: Loaded, kind: BookingNoticeKind, d: BookingMailData): Promise<void> {
  if (!b.contact_id) return;
  const contact = await trx
    .selectFrom("contacts")
    .select(["id", "phone_e164", "owner_user_id", "anonymized_at", "blocked_at"])
    .where("organization_id", "=", org)
    .where("id", "=", b.contact_id)
    .executeTakeFirst();
  if (!contact) return;
  const r = await queueWhatsappToContact(trx, org, contact, bookingWhatsappText(kind, d), { reason: `Agenda: ${b.title}` });
  if (r.status === "skip") logger.info({ booking_id: b.id, kind, reason: r.reason }, "aviso da reunião no WhatsApp pulado");
}

/**
 * `booking.remind` (Fase 8b): lembrete no WhatsApp 1 dia ou 1 hora antes. O trigger cria o job
 * com o horário da reunião; remarcada (horário diferente), cancelada ou lembrete desligado no
 * tipo = não manda nada.
 */
export async function remindBooking(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const p = payloadOf<{ booking_id?: string; kind?: string; starts_at?: string }>(job);
  if (!orgId || !p.booking_id || (p.kind !== "dia_antes" && p.kind !== "hora_antes")) throw new PermanentError("Lembrete sem reunião ou tipo.");
  const kind = p.kind;
  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    await lock(trx, p.booking_id!);
    const b = await loadBooking(trx, org, p.booking_id!);
    if (!b || b.status !== "agendada") return;
    if (!p.starts_at || new Date(p.starts_at).getTime() !== new Date(b.starts_at).getTime()) return;
    if (new Date(b.starts_at).getTime() <= Date.now()) return;
    if (kind === "dia_antes" ? !b.remind_day_before : !b.remind_hour_before) return;
    await whatsappNotice(trx, org, b, kind, mailData(b));
  });
}

async function linkCrm(orgId: string, id: string): Promise<void> {
  await withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    await lock(trx, id);
    const b = await trx
      .selectFrom("bookings as b")
      .innerJoin("booking_event_types as t", (j) => j.onRef("t.organization_id", "=", "b.organization_id").onRef("t.id", "=", "b.event_type_id"))
      .select(["b.id", "b.status", "b.contact_id", "b.lead_id", "b.host_user_id", "b.invitee_name", "b.invitee_email", "b.invitee_phone", "b.title", "t.pipeline_id", "t.stage_id"])
      .where("b.organization_id", "=", org)
      .where("b.id", "=", id)
      .executeTakeFirst();
    if (!b || b.status !== "agendada" || (b.contact_id && (b.lead_id || !b.stage_id))) return;

    let contactId = b.contact_id;
    if (!contactId) {
      const phone = normalizePhone(b.invitee_phone);
      const email = b.invitee_email?.toLowerCase() ?? null;
      const consent = sql`jsonb_build_object('agendamento', ${JSON.stringify({ source: "agendamento", booking_id: b.id, at: new Date().toISOString() })}::jsonb)`;
      const existing = await findContact(trx, org, phone, email);
      if (existing) {
        await trx
          .updateTable("contacts")
          .set({ phone_e164: existing.phone_e164 ?? phone, email: existing.email ?? email, consent: sql`consent || ${consent}` })
          .where("organization_id", "=", org)
          .where("id", "=", existing.id)
          .execute();
        contactId = existing.id;
      } else if (phone || email) {
        contactId = (
          await trx
            .insertInto("contacts")
            .values({
              organization_id: org,
              name: b.invitee_name.slice(0, 160),
              phone_e164: phone,
              email,
              owner_user_id: b.host_user_id,
              source: "agenda",
              source_meta: JSON.stringify({ booking_id: b.id }),
              consent: sql`${consent}`,
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
      }
    }
    if (!contactId) return;

    let leadId = b.lead_id;
    if (!leadId && b.pipeline_id && b.stage_id) {
      const first = await trx.selectFrom("leads").select("rank").where("organization_id", "=", org).where("stage_id", "=", b.stage_id).orderBy("rank").limit(1).executeTakeFirst();
      const open = await trx
        .selectFrom("leads")
        .select(["id", "stage_id"])
        .where("organization_id", "=", org)
        .where("contact_id", "=", contactId)
        .where("pipeline_id", "=", b.pipeline_id)
        .where("status", "=", "open")
        .orderBy("created_at", "desc")
        .executeTakeFirst();
      if (open) {
        if (open.stage_id !== b.stage_id) {
          await trx.updateTable("leads").set({ stage_id: b.stage_id, rank: rankForTop(first?.rank ?? null) }).where("organization_id", "=", org).where("id", "=", open.id).execute();
        }
        leadId = open.id;
      } else {
        leadId = (
          await trx
            .insertInto("leads")
            .values({
              organization_id: org,
              pipeline_id: b.pipeline_id,
              stage_id: b.stage_id,
              contact_id: contactId,
              title: b.invitee_name.slice(0, 160),
              rank: rankForTop(first?.rank ?? null),
              owner_user_id: b.host_user_id,
              source: "agenda",
              source_meta: JSON.stringify({ booking_id: b.id }),
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
      }
    } else if (!leadId) {
      // Sem etapa no tipo: liga ao lead aberto mais recente do contato, se houver.
      leadId =
        (
          await trx
            .selectFrom("leads")
            .select("id")
            .where("organization_id", "=", org)
            .where("contact_id", "=", contactId)
            .where("status", "=", "open")
            .orderBy("created_at", "desc")
            .executeTakeFirst()
        )?.id ?? null;
    }
    await trx.updateTable("bookings").set({ contact_id: contactId, lead_id: leadId }).where("organization_id", "=", org).where("id", "=", id).execute();
  });
}

export async function syncBooking(job: Job): Promise<void> {
  const orgId = job.organization_id;
  const { booking_id: id } = payloadOf<{ booking_id?: string }>(job);
  if (!orgId || !id) throw new PermanentError("Job sem organização ou reunião.");
  await linkCrm(orgId, id);
  await syncGoogle(job, orgId, id);
  await sendNotices(orgId, id);
}
