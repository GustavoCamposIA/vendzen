import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { ORG_A, PASSWORD, USERS, expectAccessible, signIn } from "./helpers";

// Instalação própria (ADR 0026): cadastro só por convite e só o admin cria empresa.
// A exceção da primeira conta (banco sem ninguém) é coberta no smoke test do instalador.

const closed = async (value: boolean) =>
  getTestDb().updateTable("platform_settings").set({ signup_enabled: !value, org_creation_open: !value }).execute();

test.describe.configure({ mode: "serial" });

test.beforeAll(() => closed(true));
test.afterAll(async () => {
  await closed(false);
  await closeTestDb();
});

const uid = () => randomUUID().slice(0, 8);

async function signUp(page: import("@playwright/test").Page, email: string) {
  await page.goto("/cadastrar");
  await page.getByLabel("Seu nome").fill("Pessoa Convidada");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Criar conta" }).click();
}

test("cadastro fechado: sem convite não cria conta; com convite cria, mas não cria empresa", async ({ page }) => {
  await signUp(page, `sem-convite-${uid()}@exemplo.test`);
  await expect(page.getByText("Novos cadastros estão fechados")).toBeVisible();
  await expectAccessible(page);

  // Convite pendente para o e-mail → a conta é criada.
  const email = `convidada-${uid()}@exemplo.test`;
  await getTestDb()
    .insertInto("invitations")
    .values({ organization_id: ORG_A, email, role: "agent", token_hash: `e2e-${randomUUID()}` })
    .execute();
  await signUp(page, email);
  await page.waitForURL(/\/criar-organizacao/);
  await expect(page.getByRole("heading", { name: "Falta um convite" })).toBeVisible();
  await expect(page.getByRole("main").getByText(email)).toBeVisible();
  await expect(page.getByRole("button", { name: "Criar organização" })).toHaveCount(0);
  await expectAccessible(page);
});

test("cadastro fechado: o admin da plataforma ainda cria empresa e vê as duas chaves", async ({ page }) => {
  await signIn(page, USERS.platform);
  await page.goto("/criar-organizacao");
  await expect(page.getByRole("button", { name: "Criar organização" })).toBeVisible();

  await page.goto("/admin/configuracoes");
  await expect(page.getByRole("switch", { name: "Cadastro aberto" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Qualquer conta cria empresa" })).not.toBeChecked();
  await expectAccessible(page);
});
