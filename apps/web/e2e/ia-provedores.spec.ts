import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

/**
 * Fase 6: chave de IA de qualquer provedor (ADR 0028). Roda na empresa B (Horizonte), que no seed
 * conversa pelo provedor falso, para não mexer na chave de conversa da empresa A. Nenhuma chamada
 * real: o endereço salvo é um IP de documentação (203.0.113.0/24), aceito na forma e nunca chamado
 * pelo worker do E2E (que não pega `ai.credential_check`).
 */

const FAKE_CRED_B = "00000000-0000-4000-f400-0000000000b1";
const STARTED = new Date();

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  const db = getTestDb();
  await db.updateTable("ai_purpose_bindings").set({ credential_id: FAKE_CRED_B }).where("organization_id", "=", ORG_B).where("purpose", "=", "conversa").execute();
  // Tudo o que este teste cadastrou na empresa B (e a conferência que ficou na fila).
  const created = await db.selectFrom("ai_provider_credentials").select("id").where("organization_id", "=", ORG_B).where("created_at", ">=", STARTED).execute();
  for (const { id } of created) {
    await db.deleteFrom("jobs").where("organization_id", "=", ORG_B).where("dedupe_key", "=", `ai.credential_check:${id}`).execute();
    await db.deleteFrom("ai_provider_credentials").where("id", "=", id).execute();
  }
  await closeTestDb();
});

test("admin cadastra provedor personalizado; endereço interno é recusado; o agente pede o modelo", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto("/configuracoes/ia");
  await expect(page.getByRole("heading", { name: "IA: chave e modelo" })).toBeVisible();

  // Endereço só aparece no personalizado.
  await expect(page.getByLabel("Endereço da API")).toHaveCount(0);
  await page.getByLabel("Provedor").selectOption("custom_openai");
  await expect(page.getByLabel("Endereço da API")).toBeVisible();
  await expectAccessible(page);

  await page.getByLabel("Endereço da API").fill("https://localhost:11434/v1");
  await page.getByLabel("Chave de API").fill("sk-teste-personalizado-123");
  await page.getByRole("button", { name: "Salvar e usar" }).click();
  await expect(page.locator("#f-base_url-error")).toHaveText("Endereço interno não é aceito: use um endereço público.");

  await page.getByLabel("Endereço da API").fill("https://203.0.113.10/v1");
  await page.getByLabel("Chave de API").fill("sk-teste-personalizado-123");
  await page.getByRole("button", { name: "Salvar e usar" }).click();
  await expect(page.getByText("Chave salva e em uso (Personalizado (203.0.113.10)). Testando…")).toBeVisible();
  await expect(page.getByText("gasto não medido")).toBeVisible();

  // Sem lista de modelos ainda (a chave não foi conferida): o agente pede o nome do modelo.
  await page.goto("/ia/agentes");
  await page.getByRole("button", { name: "Novo agente" }).click();
  await expect(page.getByText("Modelos de Personalizado (203.0.113.10), a chave de conversa em uso.")).toBeVisible();
  await expect(page.getByLabel("Modelo", { exact: true })).toHaveAttribute("placeholder", "nome-do-modelo, como o provedor escreve");
  await expectAccessible(page);
});
