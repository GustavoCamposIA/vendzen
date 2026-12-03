import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { ORG_A, USERS, expectAccessible, signIn } from "./helpers";

/**
 * Fase 5c: solicitações do titular (ADR 0024). O gerente registra pela página do contato,
 * aprova, baixa o ZIP da exportação e apaga os dados com recibo; atendente não chega na tela.
 * Cada execução cria contatos próprios (repetível sem db:reset). O worker do Playwright pode
 * ficar restrito a `E2E_WORKER_JOB_TYPES=lgpd.export,lgpd.erase` no banco de dev.
 */

const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomPhone = () => `+55119${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await closeTestDb();
});

async function newContact(name: string) {
  return getTestDb()
    .insertInto("contacts")
    .values({ organization_id: ORG_A, name, phone_e164: randomPhone(), email: `${uid()}@titular.test`, source: "manual" })
    .returning("id")
    .executeTakeFirstOrThrow();
}

test("gerente exporta e apaga os dados de um titular", async ({ page }) => {
  const name = `Titular ${uid()}`;
  const contact = await newContact(name);
  page.on("dialog", (d) => void d.accept());

  await signIn(page, USERS.managerA);
  await page.goto("/configuracoes/lgpd");
  await expect(page.getByRole("heading", { name: "LGPD — solicitações do titular" })).toBeVisible();
  await expectAccessible(page);

  // 1) Exportar, registrada pela página do contato.
  await page.goto(`/crm/contatos/${contact.id}`);
  await page.getByLabel("O que a pessoa pediu").selectOption("exportar");
  await page.getByLabel("Por onde chegou o pedido").selectOption("email");
  await page.getByRole("button", { name: "Registrar solicitação" }).click();
  await expect(page.getByRole("heading", { name: `Exportar (cópia dos dados): ${name}` })).toBeVisible();
  await expect(page.getByText("Aguardando aprovação")).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Aprovar e gerar arquivo" }).click();
  const download = page.getByRole("button", { name: "Baixar os dados (ZIP)" });
  await expect(download).toBeVisible({ timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
  expect(file.suggestedFilename()).toMatch(/^dados-lgpd-.+\.zip$/);
  await expectAccessible(page);

  // A lista mostra a concluída em "Todas".
  await page.goto("/configuracoes/lgpd?ver=todas");
  await expect(page.getByRole("link", { name })).toBeVisible();

  // 2) Apagar: aprovar pede confirmação e termina com o recibo.
  await page.goto(`/crm/contatos/${contact.id}`);
  await page.getByLabel("O que a pessoa pediu").selectOption("apagar");
  await page.getByRole("button", { name: "Registrar solicitação" }).click();
  await expect(page.getByRole("heading", { name: `Apagar (anonimizar): ${name}` })).toBeVisible();
  await page.getByRole("button", { name: "Aprovar e apagar" }).click();
  await expect(page.getByText("Recibo do apagamento")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Contatos anonimizados")).toBeVisible();
  await expectAccessible(page);

  await page.goto(`/crm/contatos/${contact.id}`);
  await expect(page.getByText("Dados apagados (LGPD)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Contato anonimizado" })).toBeVisible();
  // Histórico no contato: as duas solicitações, com link para o detalhe.
  await expect(page.getByText("Solicitações LGPD")).toBeVisible();
  await expect(page.locator('a[href^="/configuracoes/lgpd/"]')).toHaveCount(2);
  await expectAccessible(page);
  // O arquivo da exportação anterior sumiu junto.
  const row = await getTestDb().selectFrom("lgpd_requests").select("export_path").where("contact_id", "=", contact.id).where("kind", "=", "exportar").executeTakeFirstOrThrow();
  expect(row.export_path).toBeNull();
});

test("a API de anonimizar só registra a solicitação (202)", async ({ page }) => {
  const contact = await newContact(`Titular API ${uid()}`);
  await signIn(page, USERS.managerA);
  const res = await page.request.post(`/api/v1/contacts/${contact.id}/anonymize`, { data: { channel: "telefone" } });
  expect(res.status()).toBe(202);
  const body = (await res.json()) as { data: { lgpd_request: { id: string; status: string } } };
  expect(body.data.lgpd_request.status).toBe("aberta");
  const list = await page.request.get(`/api/v1/lgpd-requests?contact_id=${contact.id}`);
  expect(((await list.json()) as { data: { id: string }[] }).data.map((r) => r.id)).toEqual([body.data.lgpd_request.id]);
  // Nada foi apagado antes da aprovação.
  const c = await getTestDb().selectFrom("contacts").select(["name", "erased_at"]).where("id", "=", contact.id).executeTakeFirstOrThrow();
  expect(c.erased_at).toBeNull();
  // Limpa: recusa para não deixar pendência no banco de dev.
  const reject = await page.request.post(`/api/v1/lgpd-requests/${body.data.lgpd_request.id}/reject`, { data: { reason: "Teste E2E" } });
  expect(reject.ok()).toBe(true);
});

test("atendente não vê a tela de LGPD", async ({ page }) => {
  await signIn(page, USERS.agentA);
  await expect(page.getByRole("link", { name: "LGPD (titulares)" })).toHaveCount(0);
  await page.goto("/configuracoes/lgpd");
  await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
});
