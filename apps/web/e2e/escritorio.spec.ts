import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

/**
 * Fase 7: escritório dos agentes (ADR 0030). Roda na empresa B (Horizonte), só lendo, e cria uma
 * execução "em andamento" de mentira para ver o agente mudar para "Pensando" ao vivo. Nenhuma
 * chamada de IA.
 */

const SEED_AGENT_B = "00000000-0000-4000-f500-0000000000b1";
const SEED_VERSION_B = "00000000-0000-4000-f600-0000000000b1";
const FAKE_RUN = "00000000-0000-4000-f7ff-00000000e2e7";

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await getTestDb().deleteFrom("ai_agent_runs").where("id", "=", FAKE_RUN).execute();
  await closeTestDb();
});

test("gerente vê o agente na sala, o estado muda ao vivo e o painel abre", async ({ page }) => {
  await getTestDb().deleteFrom("ai_agent_runs").where("id", "=", FAKE_RUN).execute();
  await signIn(page, USERS.managerB);
  await page.getByRole("link", { name: "Escritório" }).click();
  await expect(page.getByRole("heading", { name: "Escritório dos agentes" })).toBeVisible();

  const room = page.getByRole("button", { name: /^Assistente de vendas:/ });
  await expect(room).toBeVisible();
  await expect(room).not.toHaveAccessibleName(/Pensando/);
  // O agente da empresa A não aparece aqui.
  await expect(page.getByRole("button", { name: /^Assistente da clínica:/ })).toHaveCount(0);
  await expectAccessible(page);

  // Uma execução começa: a sala muda sem recarregar (sinal ai_run → a tela relê pelo servidor).
  await getTestDb()
    .insertInto("ai_agent_runs")
    .values({ id: FAKE_RUN, organization_id: ORG_B, agent_id: SEED_AGENT_B, version_id: SEED_VERSION_B, is_test: false, status: "running" })
    .execute();
  await expect(room).toHaveAccessibleName(/Pensando numa resposta/, { timeout: 15_000 });

  await room.click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: "Agora", exact: true })).toBeVisible();
  await expect(panel.getByText(/Pensando numa resposta\. Há \d+ s\./)).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Últimas ações" })).toBeVisible();
  await expect(panel.getByText("Em andamento")).toBeVisible();
  // O axe mede a cor com a opacidade da animação de abertura: espera ela terminar.
  await panel.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await expectAccessible(page);
});

test("leitor não entra no escritório", async ({ page }) => {
  await signIn(page, USERS.viewerB);
  await expect(page.getByRole("link", { name: "Escritório" })).toHaveCount(0);
  // Com streaming o status pode já ter saído 200 quando o `forbidden()` dispara: confere a tela.
  await page.goto("/ia/escritorio");
  await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
});
