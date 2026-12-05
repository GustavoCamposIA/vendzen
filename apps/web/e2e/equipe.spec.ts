import { expect as baseExpect, test } from "@playwright/test";
import { sql } from "@vendzen/db";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

/**
 * Fase 11: agentes em equipe (ADR 0038). Roda na empresa B (Horizonte), sem chamar a IA:
 * - a aba Equipe na ficha do agente;
 * - criar uma triagem, ligar e desligar num número;
 * - a passagem entre agentes na linha do tempo da conversa (a troca é feita no banco, como o
 *   worker faria, com `app.transfer_to_agent`).
 */

const expect = baseExpect.configure({ timeout: 15_000 });

const AGENT_B1 = "00000000-0000-4000-f500-0000000000b1";
const AGENT_B2 = "00000000-0000-4000-f500-0000000000b2";
const CHANNEL_B = "00000000-0000-4000-f000-0000000000b1";
const CONV_B = "00000000-0000-4000-f100-0000000000b1";
const ROUTER = "E2E Triagem";

test.describe.configure({ mode: "serial", timeout: 90_000 });

const started = new Date();
let channelBefore: { default_ai_agent_id: string | null; default_ai_router_id: string | null };
let convBefore: { assignee_kind: "user" | "ai_agent" | null; assignee_user_id: string | null; assignee_agent_id: string | null };

test.beforeAll(async () => {
  const db = getTestDb();
  await db.deleteFrom("ai_routers").where("organization_id", "=", ORG_B).where("name", "like", "E2E %").execute();
  channelBefore = await db.selectFrom("channel_sessions").select(["default_ai_agent_id", "default_ai_router_id"]).where("id", "=", CHANNEL_B).executeTakeFirstOrThrow();
  convBefore = await db.selectFrom("conversations").select(["assignee_kind", "assignee_user_id", "assignee_agent_id"]).where("id", "=", CONV_B).executeTakeFirstOrThrow();
});

test.afterAll(async () => {
  const db = getTestDb();
  await db.updateTable("channel_sessions").set(channelBefore).where("id", "=", CHANNEL_B).execute();
  await db.deleteFrom("ai_routers").where("organization_id", "=", ORG_B).where("name", "like", "E2E %").execute();
  // Rascunhos que o teste da aba Equipe criou.
  await db.deleteFrom("ai_agent_versions").where("agent_id", "=", AGENT_B1).where("published_at", "is", null).where("created_at", ">=", started).execute();
  await db.updateTable("conversations").set({ ...convBefore, bot_silenced_until: null }).where("id", "=", CONV_B).execute();
  await closeTestDb();
});

test("gerente vê os colegas na aba Equipe e salva no rascunho", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto(`/ia/agentes/${AGENT_B1}`);
  await page.getByRole("tab", { name: "Equipe" }).click();
  const colleague = page.getByRole("checkbox", { name: /Locação/ });
  await expect(colleague).toBeVisible();
  await colleague.check();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Salvar no rascunho" }).click();
  await expect(page.getByText(/Equipe salva no rascunho \(versão \d+\)/)).toBeVisible();
});

test("gerente cria uma triagem e liga num número", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.getByRole("link", { name: "Triagem", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Triagem", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Nova triagem" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill(ROUTER);
  await dialog.getByRole("checkbox", { name: /Assistente de vendas/ }).check();
  await dialog.getByRole("checkbox", { name: /Locação/ }).check();
  await dialog.getByLabel("Agente reserva").selectOption({ label: "Assistente de vendas" });
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Criar e abrir" }).click();
  await page.waitForURL(/\/ia\/triagem\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: ROUTER, level: 1 })).toBeVisible();

  await page.getByRole("tab", { name: "Números" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Ligar a este número" }).click();
  await expect(page.getByText("Esta triagem atende")).toBeVisible();
  await expectAccessible(page);

  const ch = await getTestDb().selectFrom("channel_sessions").select(["default_ai_agent_id", "default_ai_router_id"]).where("id", "=", CHANNEL_B).executeTakeFirstOrThrow();
  expect(ch.default_ai_agent_id).toBeNull();
  expect(ch.default_ai_router_id).not.toBeNull();

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Desligar" }).click();
  await expect(page.getByRole("button", { name: "Ligar a este número" })).toBeVisible();

  await page.getByRole("tab", { name: "Decisões" }).click();
  await expect(page.getByText("Nenhuma decisão ainda")).toBeVisible();
});

test("a passagem entre agentes aparece na linha do tempo da conversa", async ({ page }) => {
  const db = getTestDb();
  await db
    .updateTable("conversations")
    .set({ assignee_kind: "ai_agent", assignee_agent_id: AGENT_B1, assignee_user_id: null })
    .where("id", "=", CONV_B)
    .execute();
  await db.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_kind', 'ai_agent', true), set_config('app.actor_id', ${AGENT_B1}, true)`.execute(trx);
    const r = await sql<{ ok: boolean }>`
      select app.transfer_to_agent(${ORG_B}::uuid, ${CONV_B}::uuid, ${AGENT_B1}::uuid, ${AGENT_B2}::uuid, 'IA: passou para Locação: Quer alugar') as ok`.execute(trx);
    expect(r.rows[0]!.ok).toBe(true);
  });

  await signIn(page, USERS.adminB);
  await page.goto(`/atendimento/${CONV_B}`);
  await expect(page.getByText("Assistente de vendas (IA) passou para Locação (IA)")).toBeVisible();
  await expect(page.getByText("Quer alugar").first()).toBeVisible();
  await expectAccessible(page);
});
