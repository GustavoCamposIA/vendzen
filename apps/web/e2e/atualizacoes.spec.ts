import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { USERS, expectAccessible, signIn } from "./helpers";

// Atualizações pela tela (Fase 9, ADR 0034). Não há vigia no computador de desenvolvimento: o teste
// faz o papel dele gravando o estado e o andamento no banco, como o infra/vigia.sh faz na VPS.

const CURRENT = "1111111111111111111111111111111111111111";
const LATEST = "3333333333333333333333333333333333333333";
const MIDDLE = "2222222222222222222222222222222222222222";

const db = () => getTestDb();
let saved: Record<string, unknown>;
const started = new Date();

async function setState(values: Record<string, unknown>) {
  await db()
    .updateTable("platform_update_state")
    .set(values as never)
    .execute();
}

const withUpdate = {
  current_sha: CURRENT,
  latest_sha: LATEST,
  changes: JSON.stringify([
    { sha: LATEST, title: "Agenda: lembrete pelo WhatsApp", date: "2026-12-03T12:00:00Z" },
    { sha: MIDDLE, title: "Migration nova das reuniões", date: "2026-12-02T12:00:00Z" },
  ]),
  changes_total: 2,
  touches_db: true,
  images_ready: true,
  check_error: null,
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  saved = await db().selectFrom("platform_update_state").selectAll().executeTakeFirstOrThrow();
  await db().deleteFrom("platform_update_requests").where("status", "in", ["pendente", "rodando"]).execute();
});

test.afterAll(async () => {
  await db().deleteFrom("platform_update_requests").where("created_at", ">=", started).execute();
  const rest: Record<string, unknown> = { ...saved };
  delete rest.id;
  delete rest.updated_at;
  await setState({ ...rest, changes: JSON.stringify(rest.changes ?? []) });
  await closeTestDb();
});

test("sem vigia: a tela explica como instalar e não deixa pedir", async ({ page }) => {
  await setState({ ...withUpdate, vigia_seen_at: null, checked_at: null });
  await signIn(page, USERS.platform);
  await page.goto("/admin/atualizacoes");
  await expect(page.getByText("O vigia das atualizações ainda não está instalado")).toBeVisible();
  await expect(page.getByText("sudo bash /opt/vendzen/app/infra/vigia.sh --install")).toBeVisible();
  await expect(page.getByRole("button", { name: "Atualizar agora" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Verificar agora" })).toBeDisabled();
  await expectAccessible(page);
});

test("versão nova: mostra o que muda, pede a atualização e acompanha até concluir", async ({ page }) => {
  await setState({ ...withUpdate, vigia_seen_at: new Date(), checked_at: new Date() });
  await signIn(page, USERS.platform);
  await page.goto("/admin/atualizacoes");

  await expect(page.getByRole("img", { name: "versão nova disponível" })).toBeVisible();
  await expect(page.getByText("Versão nova disponível")).toBeVisible();
  await expect(page.getByText("Agenda: lembrete pelo WhatsApp")).toBeVisible();
  await expect(page.getByText("Muda o banco de dados", { exact: false })).toBeVisible();
  await expect(page.getByText("As imagens desta versão estão prontas", { exact: false })).toBeVisible();
  await expectAccessible(page);

  // Atualizar pede confirmação.
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Esta versão muda o banco de dados.");
    void d.accept();
  });
  await page.getByRole("button", { name: "Atualizar agora" }).click();
  await expect(page.getByText("Esperando o vigia começar")).toBeVisible();
  const req = await db()
    .selectFrom("platform_update_requests")
    .select(["id", "kind", "status"])
    .where("status", "=", "pendente")
    .executeTakeFirstOrThrow();
  expect(req.kind).toBe("atualizar");

  // O vigia pega o pedido e anda nas etapas.
  await db().updateTable("platform_update_requests").set({ status: "rodando", started_at: new Date(), step: "imagens" }).where("id", "=", req.id).execute();
  await expect(page.locator('[aria-current="step"]')).toContainText("Imagens da versão", { timeout: 10_000 });
  await expectAccessible(page);

  // Concluiu: a tela recarrega sozinha e mostra o resultado no histórico.
  await db()
    .updateTable("platform_update_requests")
    .set({ status: "ok", step: "pronto", finished_at: new Date(), from_sha: CURRENT, to_sha: LATEST, log_tail: "==> Atualizado (3333333)" })
    .where("id", "=", req.id)
    .execute();
  await setState({ current_sha: LATEST, changes: "[]", changes_total: 0, touches_db: false });
  await expect(page.getByText("Em dia")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("cell", { name: "Concluída" })).toBeVisible();
  await expect(page.getByText("1111111 → 3333333")).toBeVisible();
  await expect(page.getByRole("button", { name: "Atualizar agora" })).toBeDisabled();
  await expect(page.getByText("Já está na versão mais nova.")).toHaveCount(0);
  await page.getByText("Registro da última atualização").click();
  await expect(page.getByText("==> Atualizado (3333333)")).toBeVisible();
  await expectAccessible(page);
});

test("quem não é admin da plataforma não vê nem consulta", async ({ page }) => {
  await signIn(page, USERS.adminB);
  const res = await page.goto("/admin/atualizacoes");
  expect(res?.status()).toBe(403);
  const api = await page.request.get("/api/admin/updates");
  expect(api.status()).toBe(403);
});
