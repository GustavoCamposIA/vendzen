import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Visual "SaaS" (ADR 0037): as telas principais abrem com o cabeçalho novo e passam no axe.
 * Só leitura, na empresa B (Horizonte).
 */

const CONV_B = "00000000-0000-4000-f100-0000000000b1";

test.describe.configure({ timeout: 120_000 });

test("telas principais com o visual novo passam no axe", async ({ page }) => {
  await signIn(page, USERS.adminB);

  await expect(page.getByRole("heading", { name: /Olá/, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /Conversas abertas/ })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/agenda");
  await expect(page.getByRole("heading", { name: "Agenda", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Semana", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("group", { name: /\(hoje\)$/ })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: "Mês", exact: true }).click();
  await expect(page.getByRole("link", { name: "Mês", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: /^Abrir a semana de / }).first()).toBeVisible();
  await expectAccessible(page);

  for (const [path, heading] of [
    ["/crm/funil", "Vendas de imóveis"],
    ["/crm/contatos", "Contatos"],
    ["/crm/tarefas", "Tarefas"],
    ["/ia/agentes", "Agentes de IA"],
    ["/configuracoes/equipe", "Equipe"],
    ["/conta", "Minha conta"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
    await expectAccessible(page);
  }

  await page.goto(`/atendimento/${CONV_B}`);
  await expect(page.getByRole("navigation", { name: "De quem" }).getByRole("link", { name: "Todas" })).toHaveAttribute("aria-current", "page");
  await expectAccessible(page);
});
