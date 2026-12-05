import { expect as baseExpect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@vendzen/db/testing";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

/**
 * Fase 10b: follow-up (ADR 0036). Roda na empresa B (Horizonte): o gerente cria um fluxo manual,
 * simula e ativa; na conversa do Rafael a equipe inicia, filtra "Em follow-up" e para. O 1º passo
 * espera 24 h: nenhuma mensagem sai durante o teste (o worker do E2E nem pega `followup.step`).
 */

// Ações de servidor recompilam no `next dev` local: folga para a primeira vez.
const expect = baseExpect.configure({ timeout: 15_000 });

const CONV_B = "00000000-0000-4000-f100-0000000000b1";
const FLOW = "E2E Retomar proposta";

test.describe.configure({ mode: "serial", timeout: 90_000 });

async function cleanup() {
  const db = getTestDb();
  await db.deleteFrom("followup_flows").where("organization_id", "=", ORG_B).where("name", "like", "E2E %").execute();
}

test.beforeAll(cleanup);
test.afterAll(async () => {
  await cleanup();
  await closeTestDb();
});

test("gerente cria, simula e ativa um fluxo de follow-up", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.getByRole("link", { name: "Follow-ups", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Follow-ups", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Novo follow-up" }).click();

  await page.getByLabel("Nome").fill(FLOW);
  await page.getByLabel("Entrada").selectOption({ label: "Manual (pela conversa ou por automação)" });
  await page.getByLabel("Esperar antes do 1º passo (horas)").fill("24");
  await page.getByLabel("Mensagem").fill("Oi, {{contato.primeiro_nome}}! Conseguiu ver a proposta?");
  await page.getByRole("button", { name: "Criar fluxo (pausado)" }).click();
  await page.waitForURL(/\/ia\/follow-ups\/[0-9a-f-]{36}$/);
  // Nasce pausado (o aviso de sucesso pode sumir enquanto a página nova carrega).
  await expect(page.getByRole("button", { name: "Ativar" })).toBeVisible();
  await expect(page.getByText("Pausado", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Simular" }).click();
  await expect(page.getByText(/^Passo 1 · /)).toBeVisible();
  await expect(page.getByText("Oi, Marina! Conseguiu ver a proposta?")).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Ativar" }).click();
  await expect(page.getByText("Fluxo ativado.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pausar" })).toBeVisible();
});

test("equipe inicia o follow-up na conversa, filtra e para", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto(`/atendimento/${CONV_B}`);
  const panel = page.getByRole("region", { name: "Follow-up" });
  await panel.getByLabel("Fluxo").selectOption({ label: FLOW });
  await panel.getByRole("button", { name: "Iniciar follow-up" }).click();
  // O painel troca o formulário pelo andamento (é a confirmação).
  await expect(panel.getByText("Passo 1 de 1")).toBeVisible();
  await expectAccessible(page);

  await page.goto("/atendimento?followup=1");
  await expect(page.getByRole("checkbox", { name: "Em follow-up" })).toBeChecked();
  await expect(page.getByRole("list", { name: "Lista de conversas" }).getByRole("link")).toHaveCount(1);

  await page.goto(`/atendimento/${CONV_B}`);
  await panel.getByRole("button", { name: "Parar follow-up" }).click();
  await expect(panel.getByRole("button", { name: "Iniciar follow-up" })).toBeVisible();

  const row = await getTestDb()
    .selectFrom("followup_enrollments as e")
    .innerJoin("followup_flows as f", "f.id", "e.flow_id")
    .select(["e.status", "e.stop_reason"])
    .where("f.organization_id", "=", ORG_B)
    .where("f.name", "=", FLOW)
    .executeTakeFirstOrThrow();
  expect(row).toEqual({ status: "parado", stop_reason: "Parado pela equipe." });
});
