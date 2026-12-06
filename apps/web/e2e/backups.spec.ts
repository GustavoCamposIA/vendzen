import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { USERS, expectAccessible, signIn } from "./helpers";

// Backups pela tela (Fase 9b, ADR 0041). Não há vigia no computador de desenvolvimento: o teste faz o
// papel dele gravando a medida e o resultado dos pedidos no banco, como o infra/vigia.sh faz na VPS.

const GB = 1024 ** 3;
const db = () => getTestDb();
let savedBackups: Record<string, unknown>;
let savedVigia: { vigia_seen_at: Date | null };
const started = new Date();

const LIST = [
  {
    path: "daily/vendzen-20261206-033000",
    size_bytes: 3 * GB,
    frees_bytes: 0,
    complete: true,
    taken_at: "2026-12-06T03:30:00-03:00",
  },
  {
    path: "weekly/vendzen-20261206-033000",
    size_bytes: 3 * GB,
    frees_bytes: 0,
    complete: true,
    taken_at: "2026-12-06T03:30:00-03:00",
  },
  {
    path: "daily/vendzen-20261205-033000",
    size_bytes: 2 * GB,
    frees_bytes: 2 * GB,
    complete: true,
    taken_at: "2026-12-05T03:30:00-03:00",
  },
  {
    path: "daily/vendzen-20261204-033000",
    size_bytes: GB,
    frees_bytes: GB,
    complete: true,
    taken_at: "2026-12-04T03:30:00-03:00",
  },
];

async function setBackups(values: Record<string, unknown>) {
  await db()
    .updateTable("platform_backup_state")
    .set(values as never)
    .execute();
}

const measured = (list: typeof LIST) => ({
  disk_total_bytes: 80 * GB,
  disk_used_bytes: 75 * GB,
  disk_free_bytes: 5 * GB,
  backups_bytes: 6 * GB,
  backups: JSON.stringify(list),
  scanned_at: new Date(),
  disk_checked_at: new Date(),
  signature: "e2e",
});

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  savedBackups = await db()
    .selectFrom("platform_backup_state")
    .selectAll()
    .executeTakeFirstOrThrow();
  savedVigia = await db()
    .selectFrom("platform_update_state")
    .select("vigia_seen_at")
    .executeTakeFirstOrThrow();
  await db()
    .deleteFrom("platform_backup_requests")
    .where("status", "in", ["pendente", "rodando"])
    .execute();
});

test.afterAll(async () => {
  await db().deleteFrom("platform_backup_requests").where("created_at", ">=", started).execute();
  const rest: Record<string, unknown> = { ...savedBackups };
  delete rest.id;
  delete rest.updated_at;
  await setBackups({ ...rest, backups: JSON.stringify(rest.backups ?? []) });
  await db()
    .updateTable("platform_update_state")
    .set({ vigia_seen_at: savedVigia.vigia_seen_at })
    .execute();
  await closeTestDb();
});

test("sem vigia: explica como instalar e não deixa pedir", async ({ page }) => {
  await db().updateTable("platform_update_state").set({ vigia_seen_at: null }).execute();
  await setBackups(measured(LIST));
  await signIn(page, USERS.platform);
  await page.goto("/admin/backups");
  await expect(page.getByText("O vigia ainda não está instalado")).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Selecionar Diário de 05/12/2026 03:30" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Guardar Diário de 05/12/2026 03:30" }),
  ).toBeDisabled();
  await expectAccessible(page);
});

test("mostra o espaço, apaga os escolhidos e guarda um backup", async ({ page }) => {
  // Vigia "vivo" pelo teste todo (o horário fica no futuro para não ficar sem sinal no meio).
  await db()
    .updateTable("platform_update_state")
    .set({ vigia_seen_at: new Date(Date.now() + 60 * 60_000) })
    .execute();
  await setBackups(measured(LIST));
  await signIn(page, USERS.platform);
  await page.goto("/admin/backups");

  await expect(page.getByRole("link", { name: "Backups" })).toBeVisible();
  await expect(page.getByText("O disco da VPS está quase cheio")).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Disco: 75 GB usados de 80 GB, sendo 6 GB de backups." }),
  ).toBeVisible();
  await expect(page.getByText("4 backups · medido em", { exact: false })).toBeVisible();
  // O mais novo fica sempre; o semanal é a mesma cópia do diário.
  await expect(
    page.getByRole("checkbox", { name: "Selecionar Diário de 06/12/2026 03:30" }),
  ).toBeDisabled();
  await expect(page.getByText("O backup mais novo fica sempre.")).toBeVisible();
  await expect(
    page.getByText("Mesma cópia do diário deste horário", { exact: false }),
  ).toBeVisible();
  await expectAccessible(page);

  // Seleção: o semanal sozinho não libera nada; com o de 05/12, libera 2 GB.
  await page.getByRole("checkbox", { name: "Selecionar Semanal de 06/12/2026 03:30" }).check();
  await expect(page.getByText("Libera cerca de 0 B no disco.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Selecionar Diário de 05/12/2026 03:30" }).check();
  await expect(page.getByText("Libera cerca de 2 GB no disco.")).toBeVisible();

  page.once("dialog", (d) => {
    expect(d.message()).toContain("Apagar estes 2 backups?");
    expect(d.message()).toContain("• Semanal de 06/12/2026 03:30");
    expect(d.message()).toContain("Não dá para desfazer.");
    void d.accept();
  });
  await page.getByRole("button", { name: "Apagar 2 selecionados" }).click();
  await expect(page.getByText("2 pedidos enviados: o vigia apaga em até 1 minuto.")).toBeVisible();
  await expect(page.getByText("Na fila: apagar")).toHaveCount(2);
  const asked = await db()
    .selectFrom("platform_backup_requests")
    .select(["id", "kind", "backup", "status"])
    .where("created_at", ">=", started)
    .orderBy("backup")
    .execute();
  expect(asked.map((r) => [r.kind, r.backup, r.status])).toEqual([
    ["apagar", "daily/vendzen-20261205-033000", "pendente"],
    ["apagar", "weekly/vendzen-20261206-033000", "pendente"],
  ]);

  // Guardar o de 04/12.
  await page.getByRole("button", { name: "Guardar Diário de 04/12/2026 03:30" }).click();
  await expect(page.getByText("Pedido enviado: o vigia guarda em até 1 minuto.")).toBeVisible();
  await expect(page.getByText("Na fila: guardar")).toBeVisible();

  // O vigia faz os pedidos e mede de novo: a tela recarrega sozinha.
  const now = new Date();
  for (const r of asked) {
    await db()
      .updateTable("platform_backup_requests")
      .set({
        status: "ok",
        finished_at: now,
        freed_bytes: r.backup.startsWith("daily") ? 2 * GB : 0,
      })
      .where("id", "=", r.id)
      .execute();
  }
  await db()
    .updateTable("platform_backup_requests")
    .set({ status: "ok", finished_at: now })
    .where("kind", "=", "guardar")
    .where("created_at", ">=", started)
    .execute();
  await setBackups({
    ...measured([
      { ...LIST[0]!, frees_bytes: 3 * GB },
      { ...LIST[3]!, path: "kept/vendzen-20261204-033000" },
    ]),
    backups_bytes: 4 * GB,
    disk_free_bytes: 7 * GB,
  });
  await expect(page.getByText("2 backups · medido em", { exact: false })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("cell", { name: "Guardado", exact: true })).toBeVisible();
  await expect(page.getByText("liberou 2 GB")).toBeVisible();
  await expect(page.getByText("Na fila:", { exact: false })).toHaveCount(0);
  // O guardado não tem "Guardar" e pode ser apagado; o mais novo continua protegido.
  await expect(
    page.getByRole("button", { name: "Guardar Diário de 04/12/2026 03:30" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: "Selecionar Guardado de 04/12/2026 03:30" }),
  ).toBeEnabled();
  await expectAccessible(page);
});

test("quem não é admin da plataforma não vê", async ({ page }) => {
  await signIn(page, USERS.adminB);
  const res = await page.goto("/admin/backups");
  expect(res?.status()).toBe(403);
});
