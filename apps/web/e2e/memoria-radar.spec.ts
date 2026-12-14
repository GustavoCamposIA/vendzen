import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Memória do contato e radar (Fase 13, ADR 0044): o atendente vê o que os agentes sabem do
 * contato e acrescenta uma lembrança; o radar abre para quem vê a inbox.
 */

test("memória: o atendente vê as lembranças do contato e guarda uma nova", async ({ page }) => {
  await signIn(page, USERS.agentA);
  await page.goto("/crm/contatos/00000000-0000-4000-c000-0000000000a1");
  const memory = page.getByRole("list", { name: "Lembranças do contato" });
  await expect(memory.getByText("Prefere atendimento de manhã, antes das 10h.")).toBeVisible();
  await expect(memory.getByText("Tem medo de agulha: explicar a anestesia com calma.")).toBeVisible();

  const fact = `Pediu para falar só por áudio ${Date.now()}`;
  await page.getByLabel("Nova lembrança").fill(fact);
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Lembrança guardada.")).toBeVisible();
  await expect(memory.getByText(fact)).toBeVisible();
  // A lembrança do agente só o gerente apaga: o atendente vê o botão só na dele.
  await expect(page.getByRole("button", { name: `Apagar: ${fact}` })).toBeVisible();
  await expect(page.getByRole("button", { name: "Apagar: Tem medo de agulha: explicar a anestesia com calma." })).toHaveCount(0);
  await expectAccessible(page);
});

test("radar: abre pela barra lateral com os números e o aviso do sentimento", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/atendimento");
  await page.getByRole("link", { name: "Radar" }).click();
  await expect(page.getByRole("heading", { name: "Radar", level: 1 })).toBeVisible();
  await expect(page.getByText("No radar")).toBeVisible();
  await expect(page.getByText(/A leitura de sentimento está desligada/)).toBeVisible();
  await expectAccessible(page);
});
