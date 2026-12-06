/**
 * `booking.sync` (Fase 8a, ADR 0032) contra o banco local, com o Google e o SMTP falsos: marcar
 * cria o evento com Meet e manda o convite (.ics) com o link; remarcar atualiza o mesmo evento;
 * cancelar apaga e manda o CANCEL; sem Google a reunião segue sem Meet; acesso revogado marca a
 * conexão; erro passageiro espera (o e-mail só sai com o link ou na última tentativa).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encryptPii } from "@vendzen/core/pii";
import { closeDb, sql } from "@vendzen/db";
import { SEED, closeTestDb, getTestDb } from "@vendzen/db/testing";
import { integrationSecretKeys, setGoogleFetchForTests } from "../src/integrations";
import { setMailForTests, type OutgoingMail } from "../src/mail";
import { optOutHash } from "../src/jobs/whatsapp";
import { drain } from "../src/worker";

const db = () => getTestDb();
let orgId: string;
let typeId: string;
let seq = 0;
let mails: OutgoingMail[] = [];
let calls: string[] = [];
let googleMode: "ok" | "revoked" | "down" = "ok";
const events = new Set<string>();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function fakeGoogle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.pathname}`);
  if (url.hostname === "oauth2.googleapis.com") {
    if (googleMode === "revoked") return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
    return json({ access_token: `at-${seq}`, expires_in: 3600 });
  }
  if (googleMode === "down") return json({ error: { message: "Backend Error" } }, 503);
  const id = url.pathname.split("/events/")[1];
  if (method === "POST") {
    const body = JSON.parse(String(init!.body)) as { id: string };
    if (events.has(body.id)) return json({ error: { message: "already exists" } }, 409);
    events.add(body.id);
    return json({ id: body.id, iCalUID: `${body.id}@google.com`, conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/abc-defg-hij" }] } });
  }
  if (method === "PATCH") return json({ id, iCalUID: `${id}@google.com`, hangoutLink: "https://meet.google.com/abc-defg-hij" });
  if (method === "DELETE") return new Response(null, { status: 204 });
  return json({}, 404);
}

const inDays = (d: number, h = 15) => {
  const t = new Date();
  t.setUTCDate(t.getUTCDate() + d);
  t.setUTCHours(h, 0, 0, 0);
  return t;
};

async function book(start = inDays(3), extra: Record<string, unknown> = {}) {
  return db()
    .insertInto("bookings")
    .values({
      organization_id: orgId,
      event_type_id: typeId,
      starts_at: start,
      ends_at: new Date(start.getTime() + 30 * 60_000),
      invitee_name: "Maria Souza",
      invitee_email: "maria@exemplo.test",
      invitee_phone: "+5511988887777",
      invitee_timezone: "America/Sao_Paulo",
      answers: JSON.stringify({ empresa: "Padaria da Maria" }),
      source: "pagina",
      ...extra,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

const booking = (id: string) =>
  db()
    .selectFrom("bookings")
    .select(["meet_url", "google_event_id", "google_ical_uid", "google_status", "google_error", "notify_pending"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

async function connect() {
  await db()
    .insertInto("calendar_connections")
    .values({
      organization_id: orgId,
      user_id: SEED.a.manager,
      account_email: "gerente.google@exemplo.test",
      refresh_token_enc: encryptPii(integrationSecretKeys(), "rt-teste"),
    })
    .execute();
}

beforeAll(async () => {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(db());
  if (r.rows[0]!.n > 0) throw new Error("Há um worker escutando a fila (pnpm dev?). Pare o worker e rode de novo.");
  process.env.GOOGLE_CLIENT_ID = "cid-teste";
  process.env.GOOGLE_CLIENT_SECRET = "csecret-teste";
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setMailForTests(async (m) => void mails.push(m));
});

beforeEach(async () => {
  seq++;
  mails = [];
  calls = [];
  googleMode = "ok";
  orgId = (
    await db()
      .insertInto("organizations")
      .values({ name: "Agenda Teste", slug: `agenda-${Date.now()}-${seq}`, created_by: SEED.a.admin })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await db().insertInto("organization_members").values({ organization_id: orgId, user_id: SEED.a.manager, role: "manager" }).execute();
  typeId = (
    await db()
      .insertInto("booking_event_types")
      .values({
        organization_id: orgId,
        owner_user_id: SEED.a.manager,
        slug: "diagnostico",
        name: "Diagnóstico",
        questions: JSON.stringify([{ key: "empresa", label: "Empresa", kind: "texto", required: true }]),
        email_note: "Leve seus números do mês.",
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
});

afterEach(async () => {
  await db().deleteFrom("jobs").where("organization_id", "=", orgId).execute();
  await db().deleteFrom("organizations").where("id", "=", orgId).execute();
});

afterAll(async () => {
  setGoogleFetchForTests(undefined);
  setMailForTests(null);
  await closeDb();
  await closeTestDb();
});

describe("booking.sync", () => {
  it("marcar cria o evento com Meet e manda o convite com o link; repetir não duplica", async () => {
    await connect();
    const { id } = await book();
    await drain(2, ["booking.sync"]);

    expect(await booking(id)).toMatchObject({
      google_status: "ok",
      meet_url: "https://meet.google.com/abc-defg-hij",
      google_event_id: id.replace(/-/g, ""),
      notify_pending: null,
    });
    expect(calls).toEqual(["POST /token", "POST /calendar/v3/calendars/primary/events"]);

    const [invitee, host] = mails;
    expect(invitee!.to).toBe("maria@exemplo.test");
    expect(invitee!.subject).toMatch(/^Reunião confirmada: Diagnóstico/);
    expect(invitee!.text).toContain("Google Meet: https://meet.google.com/abc-defg-hij");
    expect(invitee!.text).toContain("Leve seus números do mês.");
    expect(invitee!.text).toMatch(/\/reuniao\/[0-9a-f-]+\?t=[0-9a-f]{40}/);
    expect(invitee!.ics!.method).toBe("REQUEST");
    expect(invitee!.ics!.content).toContain(`UID:${id.replace(/-/g, "")}@google.com`);
    expect(invitee!.ics!.content).toContain("ORGANIZER;CN=");
    expect(host!.text).toContain("Empresa: Padaria da Maria");
    expect(host!.ics).toBeNull(); // o evento já está no Google de quem atende

    // Job repetido (ex.: reenfileirado à mão): sem e-mail novo, evento atualizado no lugar.
    await sql`select app.enqueue_job(${orgId}::uuid, 'booking.sync', ${JSON.stringify({ booking_id: id })}::jsonb, 'teste-repetido')`.execute(db());
    await drain(2, ["booking.sync"]);
    expect(mails).toHaveLength(2);
  });

  it("remarcar atualiza o mesmo evento e avisa; cancelar apaga e manda o CANCEL", async () => {
    await connect();
    const { id } = await book();
    await drain(2, ["booking.sync"]);
    mails = [];
    calls = [];

    await db().updateTable("bookings").set({ starts_at: inDays(4), ends_at: new Date(inDays(4).getTime() + 30 * 60_000) }).where("id", "=", id).execute();
    await drain(2, ["booking.sync"]);
    expect(calls.filter((c) => !c.endsWith("/token"))).toEqual([
      "POST /calendar/v3/calendars/primary/events",
      `PATCH /calendar/v3/calendars/primary/events/${id.replace(/-/g, "")}`,
    ]);
    expect(mails[0]!.subject).toMatch(/^Reunião remarcada/);
    expect(mails[0]!.ics!.content).toContain("SEQUENCE:1");

    mails = [];
    calls = [];
    await db().updateTable("bookings").set({ status: "cancelada", cancel_reason: "Imprevisto", cancelled_by: "convidado" }).where("id", "=", id).execute();
    await drain(2, ["booking.sync"]);
    expect(calls.filter((c) => !c.endsWith("/token"))).toEqual([`DELETE /calendar/v3/calendars/primary/events/${id.replace(/-/g, "")}`]);
    expect(mails[0]!.subject).toBe("Reunião cancelada: Diagnóstico");
    expect(mails[0]!.text).toContain("Motivo: Imprevisto");
    expect(mails[0]!.ics!.method).toBe("CANCEL");
    expect(mails[0]!.text).not.toContain("/reuniao/");
  });

  it("sem Google conectado: segue sem Meet e quem atende recebe o convite por e-mail", async () => {
    const { id } = await book(inDays(3), { location_kind: "google_meet" });
    await drain(2, ["booking.sync"]);
    expect(await booking(id)).toMatchObject({ google_status: "sem_google", meet_url: null, notify_pending: null });
    expect(calls).toEqual([]);
    expect(mails[0]!.text).toContain("o link da chamada vai por e-mail");
    expect(mails[1]!.ics?.method).toBe("REQUEST");
  });

  it("acesso revogado: conexão em erro, reunião segue sem o Google e o aviso sai", async () => {
    await connect();
    googleMode = "revoked";
    const { id } = await book();
    await drain(2, ["booking.sync"]);
    expect(await booking(id)).toMatchObject({ google_status: "erro", notify_pending: null });
    const conn = await db().selectFrom("calendar_connections").select(["status", "last_error"]).where("organization_id", "=", orgId).executeTakeFirstOrThrow();
    expect(conn.status).toBe("erro");
    expect(conn.last_error).toMatch(/Conecte de novo/);
    expect(mails).toHaveLength(2);
  });

  it("CRM: acha o contato pelo e-mail (sem duplicar) e põe o lead na etapa do tipo", async () => {
    await sql`select app.seed_default_crm(${orgId})`.execute(db());
    const stage = await db()
      .selectFrom("stages as s")
      .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
      .select(["s.id", "s.pipeline_id"])
      .where("s.organization_id", "=", orgId)
      .where("p.is_default", "=", true)
      .orderBy("s.position", "desc")
      .where("s.is_won", "=", false)
      .where("s.is_lost", "=", false)
      .limit(1)
      .executeTakeFirstOrThrow();
    await db().updateTable("booking_event_types").set({ pipeline_id: stage.pipeline_id, stage_id: stage.id }).where("id", "=", typeId).execute();
    const existing = await db()
      .insertInto("contacts")
      .values({ organization_id: orgId, name: "Maria (já cadastrada)", email: "maria@exemplo.test" })
      .returning("id")
      .executeTakeFirstOrThrow();

    const { id } = await book();
    await drain(2, ["booking.sync"]);
    const b = await db().selectFrom("bookings").select(["contact_id", "lead_id"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(b.contact_id).toBe(existing.id);
    const lead = await db().selectFrom("leads").select(["stage_id", "owner_user_id", "source"]).where("id", "=", b.lead_id!).executeTakeFirstOrThrow();
    expect(lead).toEqual({ stage_id: stage.id, owner_user_id: SEED.a.manager, source: "agenda" });
    const contact = await db().selectFrom("contacts").select(["phone_e164", "consent"]).where("id", "=", existing.id).executeTakeFirstOrThrow();
    expect(contact.phone_e164).toBe("+5511988887777");
    expect(contact.consent).toHaveProperty("agendamento");

    // Segunda reunião do mesmo contato: o mesmo lead.
    const second = await book(inDays(5));
    await drain(2, ["booking.sync"]);
    const b2 = await db().selectFrom("bookings").select(["contact_id", "lead_id"]).where("id", "=", second.id).executeTakeFirstOrThrow();
    expect(b2).toEqual(b);
    expect(await db().selectFrom("contacts").select("id").where("organization_id", "=", orgId).execute()).toHaveLength(1);
  });

  it("Google fora do ar: o aviso espera; na última tentativa sai sem o Meet", async () => {
    await connect();
    googleMode = "down";
    const { id } = await book();
    await drain(2, ["booking.sync"]);
    expect(await booking(id)).toMatchObject({ google_status: "pendente", notify_pending: "confirmacao" });
    expect(mails).toEqual([]);

    await db()
      .updateTable("jobs")
      .set((eb) => ({ attempts: eb("max_attempts", "-", 1), run_at: new Date() }))
      .where("organization_id", "=", orgId)
      .where("type", "=", "booking.sync")
      .execute();
    await drain(2, ["booking.sync"]);
    expect(await booking(id)).toMatchObject({ google_status: "erro", notify_pending: null, meet_url: null });
    expect(mails).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Fase 8b (ADR 0033): aviso e lembretes no WhatsApp
// ---------------------------------------------------------------------------

async function whatsappSetup() {
  const channel = await db()
    .insertInto("channel_sessions")
    .values({ organization_id: orgId, name: "Recepção", webhook_secret_enc: "v1.x.y.z", status: "working", create_lead_on_new_conversation: false })
    .returning("id")
    .executeTakeFirstOrThrow();
  const contact = await db()
    .insertInto("contacts")
    .values({ organization_id: orgId, name: "Maria Souza", email: "maria@exemplo.test", phone_e164: "+5511988887777" })
    .returning(["id", "phone_e164"])
    .executeTakeFirstOrThrow();
  return { channelId: channel.id, contact };
}

const outbox = () =>
  db()
    .selectFrom("messages")
    .select(["body", "status", "sent_via", "direction"])
    .where("organization_id", "=", orgId)
    .where("direction", "=", "out")
    .orderBy("created_at")
    .execute();

async function runReminders() {
  await db().updateTable("jobs").set({ run_at: new Date() }).where("organization_id", "=", orgId).where("type", "=", "booking.remind").execute();
  await drain(4, ["booking.remind"]);
}

describe("WhatsApp da agenda (Fase 8b)", () => {
  it("confirmação vai pelo WhatsApp com o link de remarcar; lembretes saem no horário", async () => {
    const { contact } = await whatsappSetup();
    await book(inDays(3), { contact_id: contact.id });
    await drain(2, ["booking.sync"]);
    const [confirm] = await outbox();
    expect(confirm).toMatchObject({ status: "queued", sent_via: "automation" });
    expect(confirm!.body).toContain("Olá, Maria!");
    expect(confirm!.body).toContain("está confirmada");
    expect(confirm!.body).toMatch(/\/reuniao\/[0-9a-f-]+\?t=/);

    await runReminders();
    const all = await outbox();
    expect(all).toHaveLength(3);
    const reminders = all.slice(1).map((m) => m.body ?? "");
    expect(reminders.some((b) => b.includes("amanhã"))).toBe(true);
    expect(reminders.some((b) => b.includes("começa daqui a pouco"))).toBe(true);
  });

  it("só pelo agente (Fase 8d): avisos dizem que outro horário é pelo WhatsApp e o link só cancela", async () => {
    const { contact } = await whatsappSetup();
    await db().updateTable("booking_event_types").set({ public_page: false }).where("id", "=", typeId).execute();
    await book(inDays(3), { contact_id: contact.id });
    await drain(2, ["booking.sync"]);
    const [confirm] = await outbox();
    expect(confirm!.body).toContain("Precisa de outro horário? é só responder aqui. Para cancelar:");
    expect(confirm!.body).not.toContain("remarcar");
    const invitee = mails.find((m) => m.to === "maria@exemplo.test")!;
    expect(invitee.text).toContain("é só responder na nossa conversa do WhatsApp");
    expect(invitee.action?.label).toBe("Cancelar reunião");
  });

  it("remarcada: o lembrete do horário antigo não sai; tipo com avisos desligados não manda nada", async () => {
    const { contact } = await whatsappSetup();
    const { id } = await book(inDays(3), { contact_id: contact.id });
    await db().updateTable("bookings").set({ starts_at: inDays(5), ends_at: new Date(inDays(5).getTime() + 30 * 60_000) }).where("id", "=", id).execute();
    await db()
      .updateTable("jobs")
      .set({ run_at: new Date() })
      .where("organization_id", "=", orgId)
      .where("type", "=", "booking.remind")
      .where(sql<boolean>`(payload->>'starts_at')::timestamptz <> ${inDays(5)}::timestamptz`)
      .execute();
    await drain(4, ["booking.remind"]);
    expect(await outbox()).toEqual([]);

    await db().updateTable("booking_event_types").set({ whatsapp_notices: false, remind_day_before: false, remind_hour_before: false }).where("id", "=", typeId).execute();
    await drain(2, ["booking.sync"]);
    await runReminders();
    expect(await outbox()).toEqual([]);
    expect(mails.length).toBeGreaterThan(0); // o e-mail continua saindo
  });

  it("STOP: quem pediu para não receber não ganha aviso nem lembrete", async () => {
    const { contact } = await whatsappSetup();
    await db().insertInto("opt_outs").values({ organization_id: orgId, address_hash: optOutHash(contact.phone_e164!), contact_id: contact.id, source: "stop" }).execute();
    await book(inDays(3), { contact_id: contact.id });
    await drain(2, ["booking.sync"]);
    await runReminders();
    expect(await outbox()).toEqual([]);
  });
});
