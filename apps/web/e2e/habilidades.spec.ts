import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Habilidades e versões (Fase 16, ADR 0047): o gerente cria uma habilidade, liga no agente (vai
 * para o rascunho) e vê na aba Versões o que mudou. Não publica nada.
 */

const AGENT = "00000000-0000-4000-f500-0000000000a2";

test("habilidade: cria, liga no agente e aparece no que mudou", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/ia/habilidades");
  await expect(page.getByRole("heading", { name: "Habilidades", level: 1 })).toBeVisible();
  await expectAccessible(page);

  const name = `Pós-venda ${Date.now()}`;
  await page.getByRole("button", { name: "Nova habilidade" }).click();
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("Instruções").fill("- Pergunte como foi o atendimento.\n- Ofereça o retorno em 6 meses.");
  await page.getByRole("button", { name: "Criar habilidade" }).click();
  await expect(page.getByText("Habilidade criada.", { exact: false })).toBeVisible();
  await expect(page.getByRole("list", { name: "Habilidades" })).toContainText(name);

  await page.goto(`/ia/agentes/${AGENT}`);
  await page.getByRole("tab", { name: "Habilidades" }).click();
  await page.getByRole("checkbox", { name: new RegExp(name) }).check();
  await page.getByRole("button", { name: "Salvar no rascunho" }).click();
  await expect(page.getByText(/Habilidades salvas no rascunho/)).toBeVisible();

  await page.getByRole("tab", { name: /^Versões/ }).click();
  await page.getByText(/^O que mudou desde a versão \d+$/).first().click();
  await expect(page.getByText(new RegExp(`Habilidades:.*${name}`)).first()).toBeVisible();
  await expectAccessible(page);

  // Em uso: não aparece o botão de apagar.
  await page.goto("/ia/habilidades");
  await expect(page.getByRole("button", { name: `Apagar ${name}` })).toHaveCount(0);
});
