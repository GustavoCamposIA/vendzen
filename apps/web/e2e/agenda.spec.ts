import { expect, test } from "@playwright/test";
import { sql } from "@vendzen/db";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

/**
 * Fase 8a: agenda própria (ADR 0032). Roda na empresa B (Horizonte), no tipo "Conversa inicial" do
 * seed, e espera o worker do E2E rodar o job `booking.sync` (CRM + e-mail; o Google fica no teste
 * do worker). No banco de dev, rode com `E2E_WORKER_JOB_TYPES=booking.sync` para o worker não
 * mexer nos jobs reais.
 */

const EMAIL = "e2e.agenda@exemplo.test";
const TYPE_B = "00000000-0000-4000-8a00-0000000000b1";

async function cleanup() {
  const db = getTestDb();
  const ids = (await db.selectFrom("bookings").select("id").where("organization_id", "=", ORG_B).where("invitee_email", "=", EMAIL).execute()).map((r) => r.id);
  for (const id of ids) {
    await db.deleteFrom("jobs").where("type", "=", "booking.sync").where(sql<string>`payload->>'booking_id'`, "=", id).execute();
  }
  if (ids.length) await db.deleteFrom("bookings").where("id", "in", ids).execute();
  // Com o worker ligado, o job liga a reunião ao CRM e cria o contato: some junto.
  await db.deleteFrom("contacts").where("organization_id", "=", ORG_B).where("email", "=", EMAIL).execute();
  // Fase 8d: o teste desliga a página pública do tipo do seed; volta ao normal.
  await db.updateTable("booking_event_types").set({ public_page: true }).where("id", "=", TYPE_B).execute();
}

test.describe.configure({ mode: "serial" });
test.beforeAll(cleanup);
test.afterAll(async () => {
  await cleanup();
  await closeTestDb();
});

let bookingId = "";
let manageUrl = "";

test("pessoa de fora marca pela página pública, sem login", async ({ page }) => {
  await page.goto("/agendar/imobiliaria-horizonte/conversa");
  await expect(page.getByRole("heading", { name: "Conversa inicial" })).toBeVisible();
  await expect(page.getByText("Google Meet (o link vai no e-mail)")).toBeVisible();
  await expect(page.getByRole("group", { name: "Escolha o dia" })).toBeVisible();
  await expectAccessible(page);

  const slots = page.getByRole("group", { name: /^Horários de / }).getByRole("button");
  await slots.first().click();
  await page.getByLabel("Seu nome").fill("Pessoa do E2E");
  await page.getByLabel("E-mail").fill(EMAIL);
  await page.getByLabel("WhatsApp").fill("(21) 99876-0099");
  // Formulário preenchido rápido demais é tratado como robô (mínimo de 2,5 s).
  await page.waitForTimeout(2600);
  const created = page.waitForResponse((r) => r.url().includes("/api/agendar/") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Confirmar reunião" }).click();
  const body = (await (await created).json()) as { ok: boolean; data: { id: string; manageUrl: string } };
  expect(body.ok).toBe(true);
  bookingId = body.data.id;
  manageUrl = body.data.manageUrl;

  await expect(page.getByRole("heading", { name: "Reunião confirmada" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pôr no Google Agenda" })).toHaveAttribute("href", /calendar\.google\.com/);
  await expectAccessible(page);

  // O worker (job booking.sync) liga ao CRM, marca "sem Google" (o seed não tem conexão válida)
  // e manda o e-mail, limpando o aviso pendente.
  await expect
    .poll(
      async () =>
        await getTestDb()
          .selectFrom("bookings")
          .select(["status", "notify_pending", "host_user_id", "google_status"])
          .select((eb) => eb("contact_id", "is not", null).as("linked"))
          .where("id", "=", bookingId)
          .executeTakeFirstOrThrow(),
      { timeout: 20_000 },
    )
    .toEqual({ status: "agendada", notify_pending: null, host_user_id: "00000000-0000-4000-a000-0000000000b2", google_status: "sem_google", linked: true });
});

test("gerente vê a reunião na agenda da equipe", async ({ page }) => {
  await signIn(page, USERS.managerB);
  await page.getByRole("link", { name: "Tipos de reunião" }).click();
  await expect(page.getByRole("heading", { name: "Tipos de reunião" })).toBeVisible();
  await expect(page.getByText("/agendar/imobiliaria-horizonte/conversa")).toBeVisible();
  await expectAccessible(page);

  await page.goto(`/agenda/reuniao/${bookingId}`);
  await expect(page.getByRole("heading", { name: /Conversa inicial · Pessoa do E2E/ })).toBeVisible();
  await expect(page.getByText(EMAIL)).toBeVisible();
  await expect(page.getByRole("button", { name: "Remarcar" })).toBeVisible();
  await expectAccessible(page);
});

test("só pelo agente (Fase 8d): gerente desliga a página; ela some e o link do e-mail só cancela", async ({ page, browser }) => {
  await signIn(page, USERS.managerB);
  await page.goto("/agenda/tipos");
  const card = page.locator("[data-slot=card]").filter({ hasText: "Conversa inicial" });
  await card.getByRole("button", { name: "Editar" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Página pública de agendamento").uncheck();
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(card.getByText("Só pelo agente")).toBeVisible();
  await expect(card.getByText("Sem página pública: o agente de IA marca na conversa.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Copiar link" })).toHaveCount(0);
  await expectAccessible(page);

  // Sem login: a página pública não existe mais e a API recusa marcar.
  const anon = await browser.newPage();
  const res = await anon.goto("/agendar/imobiliaria-horizonte/conversa");
  expect(res?.status()).toBe(404);
  const slots = await anon.request.get("/api/agendar/imobiliaria-horizonte/conversa");
  expect(slots.status()).toBe(404);

  // O link do e-mail: sem "Escolher outro horário"; outro horário é pelo WhatsApp.
  await anon.goto(new URL(manageUrl).pathname + new URL(manageUrl).search);
  await expect(anon.getByText("Precisa de outro horário? É só responder na nossa conversa do WhatsApp.")).toBeVisible();
  await expect(anon.getByRole("button", { name: "Escolher outro horário" })).toHaveCount(0);
  await expect(anon.getByRole("button", { name: "Cancelar reunião" })).toBeVisible();
  await anon.close();
});

test("a pessoa cancela pelo link do e-mail; link adulterado não vale", async ({ page }) => {
  await page.goto(`/reuniao/${bookingId}?t=0000000000000000000000000000000000000000`);
  await expect(page.getByRole("heading", { name: "Link inválido" })).toBeVisible();

  // O link certo é o que a confirmação devolve (HMAC do id, sem coluna no banco).
  expect(manageUrl).toContain(`/reuniao/${bookingId}?t=`);
  await page.goto(new URL(manageUrl).pathname + new URL(manageUrl).search);
  await expect(page.getByRole("heading", { name: "Conversa inicial" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Cancelar reunião" }).click();
  await page.getByLabel(/motivo/).fill("Surgiu um compromisso");
  await page.getByRole("button", { name: "Cancelar reunião" }).click();
  await expect(page.getByRole("status")).toHaveText(/Reunião cancelada/);

  const row = await getTestDb().selectFrom("bookings").select(["status", "cancelled_by", "cancel_reason"]).where("id", "=", bookingId).executeTakeFirstOrThrow();
  expect(row).toEqual({ status: "cancelada", cancelled_by: "convidado", cancel_reason: "Surgiu um compromisso" });
});
