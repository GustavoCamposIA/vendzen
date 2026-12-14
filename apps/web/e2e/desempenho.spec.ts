import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Metas e desempenho (Fase 15, ADR 0046): o gerente define uma meta da equipe e vê a tabela por
 * pessoa; o atendente vê a própria meta e as da equipe no Início.
 */

test("desempenho: o gerente define meta da equipe e baixa o CSV", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/analise/desempenho");
  await expect(page.getByRole("heading", { name: "Desempenho", level: 1 })).toBeVisible();
  await expect(page.getByRole("table", { name: "Desempenho por pessoa" })).toContainText("Equipe");
  await expectAccessible(page);

  await page.getByRole("button", { name: "Definir meta" }).click();
  await page.getByLabel("Métrica").selectOption({ label: "Tarefas concluídas" });
  await page.getByLabel("Meta", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Salvar meta" }).click();
  await expect(page.getByText("Meta salva.")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: /^Tarefas concluídas: \d+% da meta$/ })).toBeVisible();

  const csv = await page.request.get("/analise/desempenho/csv");
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain("Equipe (total)");
});

test("início: o atendente vê a própria meta", async ({ page }) => {
  await signIn(page, USERS.agentA);
  await page.goto("/inicio");
  await expect(page.getByText("Metas do mês")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: /^Sua meta · Conversas atendidas/ })).toBeVisible();
  await page.goto("/analise/desempenho");
  await expect(page.getByRole("heading", { name: "Desempenho", level: 1 })).toHaveCount(0);
});
