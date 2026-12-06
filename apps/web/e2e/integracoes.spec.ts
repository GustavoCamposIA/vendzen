import { expect as baseExpect, test } from "@playwright/test";
import { deriveSecretKeys, encryptPii } from "@vendzen/core/pii";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, signIn, USERS } from "./helpers";
import { envLocal } from "./waha";

/**
 * Fase 8c: credencial do Google pela tela (ADR 0039). O CI não tem um app OAuth de verdade: o
 * teste confere o assistente e a validação, grava a credencial no banco como a action gravaria
 * (cifrada com a chave do app) e confere o "Configurado", o Remover e o aviso da agenda.
 * O teste com o Google em si está em packages/channels (checkCredentials).
 */

const expect = baseExpect.configure({ timeout: 15_000 });
const ADMIN_B_ID = "00000000-0000-4000-a000-0000000000b1";
const CLIENT_ID = "1234567890-e2eteste.apps.googleusercontent.com";

test.describe.configure({ mode: "serial", timeout: 90_000 });

test.beforeAll(async () => {
  await getTestDb().deleteFrom("platform_integrations").execute();
});

test.afterAll(async () => {
  const db = getTestDb();
  await db.deleteFrom("platform_integrations").execute();
  await db.deleteFrom("platform_admins").where("user_id", "=", ADMIN_B_ID).execute();
  await closeTestDb();
});

test("o admin da plataforma vê o passo a passo e o endereço de volta", async ({ page }) => {
  await signIn(page, USERS.platform);
  await page.goto("/admin");
  await page.getByRole("link", { name: "Integrações" }).click();
  await expect(page.getByRole("heading", { name: "Integrações", level: 1 })).toBeVisible();
  await expect(page.getByText("Não configurado")).toBeVisible();
  await expect(page.getByRole("link", { name: /Ative a Google Calendar API/ })).toHaveAttribute("href", /console\.cloud\.google\.com/);
  await expect(page.getByTestId("google-redirect-uri")).toHaveText(/\/api\/agenda\/google\/callback$/);
  await expectAccessible(page);

  // Formato errado nem chega ao Google.
  await page.getByLabel("ID do cliente").fill("meu-app@gmail.com");
  await page.getByLabel("Chave secreta do cliente").fill("GOCSPX-chave-falsa-de-teste");
  await page.getByRole("button", { name: "Salvar e testar" }).click();
  await expect(page.getByText("Cole o ID do cliente inteiro").first()).toBeVisible();
  expect(await getTestDb().selectFrom("platform_integrations").select("id").execute()).toHaveLength(0);
});

test("credencial salva aparece como configurada e pode ser removida", async ({ page }) => {
  const keys = deriveSecretKeys(envLocal("DATA_ENCRYPTION_KEY"));
  await getTestDb()
    .insertInto("platform_integrations")
    .values({ provider: "google", client_id: CLIENT_ID, client_secret_enc: encryptPii(keys, "GOCSPX-e2e-segredo-WXYZ"), secret_last4: "WXYZ", checked_at: new Date() })
    .execute();

  await signIn(page, USERS.platform);
  await page.goto("/admin/integracoes");
  await expect(page.getByText("Configurado", { exact: true })).toBeVisible();
  await expect(page.getByText(CLIENT_ID).first()).toBeVisible();
  await expect(page.getByText("••••WXYZ")).toBeVisible();
  await expect(page.getByText("GOCSPX-e2e-segredo-WXYZ")).toHaveCount(0);
  await expectAccessible(page);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remover" }).click();
  await expect(page.getByText("Não configurado")).toBeVisible();
  expect(await getTestDb().selectFrom("platform_integrations").select("id").execute()).toHaveLength(0);
});

test("a agenda manda o admin da plataforma para o assistente e os outros para ele", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto("/agenda/google");
  await expect(page.getByText("O Google ainda não está ligado no Vendzen")).toBeVisible();
  await expect(page.getByText("Peça ao administrador da plataforma para ligar o Google.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Configurar o Google" })).toHaveCount(0);

  await getTestDb().insertInto("platform_admins").values({ user_id: ADMIN_B_ID }).onConflict((oc) => oc.doNothing()).execute();
  await page.reload();
  await page.getByRole("link", { name: "Configurar o Google" }).click();
  await page.waitForURL(/\/admin\/integracoes$/);
  await expect(page.getByRole("heading", { name: "Integrações", level: 1 })).toBeVisible();
});
