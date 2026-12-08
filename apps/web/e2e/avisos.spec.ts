import { expect, test } from "@playwright/test";
import { sql } from "@vendzen/db";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS, waitForRealtime } from "./helpers";

/**
 * Fase 10a: avisos para a equipe (ADR 0035). Roda na empresa B (Horizonte): cria um aviso pelo
 * `app.notify` (como os triggers fazem), vê o sino mudar ao vivo, abre o aviso, confere a tela
 * Avisos e salva as preferências. Sem worker e sem WhatsApp.
 */

const ADMIN_B = "00000000-0000-4000-a000-0000000000b1";
const CONV_B = "00000000-0000-4000-f100-0000000000b1";

test.describe.configure({ mode: "serial" });

async function cleanup() {
  const db = getTestDb();
  await db.deleteFrom("notifications").where("user_id", "=", ADMIN_B).where("dedupe_key", "like", "e2e-%").execute();
  await db.deleteFrom("notification_preferences").where("user_id", "=", ADMIN_B).where("organization_id", "=", ORG_B).execute();
  // Os avisos que já existiam (de outros testes ou da tela) não contam no sino.
  await db
    .updateTable("notifications")
    .set({ read_at: new Date() })
    .where("user_id", "=", ADMIN_B)
    .where("organization_id", "=", ORG_B)
    .where("read_at", "is", null)
    .execute();
}

test.beforeAll(cleanup);
test.afterAll(async () => {
  await cleanup();
  await closeTestDb();
});

test("aviso novo aparece no sino ao vivo e abre a conversa", async ({ page }) => {
  await signIn(page, USERS.adminB);
  // A conexão de tempo real precisa estar inscrita antes de criar o aviso (senão o sinal se perde):
  // o 200 da rota sai antes da inscrição; a marca só aparece com o "ready" do servidor.
  await page.goto("/inicio");
  await waitForRealtime(page);
  const bell = page.getByRole("button", { name: /^Avisos/ });
  await expect(bell).toHaveAccessibleName("Avisos");

  await sql`select app.notify(${ORG_B}::uuid, ${ADMIN_B}::uuid, 'conversa', 'Conversa com Rafael atribuída a você',
    'Teste do E2E', 'conversation', ${CONV_B}::uuid, null, 'e2e-sino', false)`.execute(getTestDb());
  await expect(bell).toHaveAccessibleName("Avisos: 1 não lido", { timeout: 15_000 });

  await bell.click();
  const item = page.getByRole("menuitem", { name: /Conversa com Rafael atribuída a você.*Teste do E2E/ });
  await expect(item).toBeVisible();
  await expectAccessible(page);
  await item.click();
  await page.waitForURL(new RegExp(`/atendimento/${CONV_B}`));
  await expect(bell).toHaveAccessibleName("Avisos");
});

test("tela Avisos filtra e marca todos como lidos", async ({ page }) => {
  await sql`select app.notify(${ORG_B}::uuid, ${ADMIN_B}::uuid, 'alerta_ia', 'Orçamento de IA perto do limite',
    'Teste do E2E', 'ai_usage', null, null, 'e2e-tela', true)`.execute(getTestDb());
  await signIn(page, USERS.adminB);
  await page.getByRole("link", { name: "Avisos", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Avisos", level: 1 })).toBeVisible();
  await expect(page.getByText("Orçamento de IA perto do limite").first()).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: /Não lidos/ }).click();
  await expect(page.getByText("Orçamento de IA perto do limite").first()).toBeVisible();
  await page.getByRole("button", { name: "Marcar todos como lidos" }).click();
  await expect(page.getByRole("button", { name: /^Avisos/ })).toHaveAccessibleName("Avisos");
});

test("preferências: silenciar um tipo e o aviso deixa de chegar", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto("/conta/avisos");
  await expect(page.getByRole("heading", { name: "Avisos", level: 1 })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("checkbox", { name: "Tarefa vencendo ou vencida" }).uncheck();
  await page.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Preferências de avisos salvas.")).toBeVisible();

  const prefs = await getTestDb()
    .selectFrom("notification_preferences")
    .select("muted_kinds")
    .where("user_id", "=", ADMIN_B)
    .where("organization_id", "=", ORG_B)
    .executeTakeFirstOrThrow();
  expect(prefs.muted_kinds).toEqual(["tarefa"]);

  const r = await sql<{ id: string | null }>`select app.notify(${ORG_B}::uuid, ${ADMIN_B}::uuid, 'tarefa', 'Tarefa vencendo',
    '', null, null, null, 'e2e-mudo', false) as id`.execute(getTestDb());
  expect(r.rows[0]?.id).toBeNull();
});
