import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Console da plataforma (/admin): barra lateral própria, visão geral com números e saúde do
 * sistema, e as listas de clientes. Só leitura: nada aqui muda dado.
 */

test("visão geral mostra os números, o gráfico e a saúde do sistema", async ({ page }) => {
  await signIn(page, USERS.platform);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Visão geral", level: 1 })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Admin" });
  await expect(nav.getByRole("link", { name: "Visão geral" })).toHaveAttribute("data-active", "true");
  await expect(page.getByRole("region", { name: "Resumo" })).toBeVisible();
  await expect(page.getByText("Mensagens por dia")).toBeVisible();
  // A tabela do gráfico (leitor de tela) tem os 30 dias.
  await expect(page.locator("figure table tbody tr")).toHaveCount(30);
  await expect(page.getByText("Saúde do sistema")).toBeVisible();
  await expect(page.getByText("Organizações recentes")).toBeVisible();
  await expectAccessible(page);
});

test("organizações e usuários aparecem com resumo e busca", async ({ page }) => {
  await signIn(page, USERS.platform);
  await page.goto("/admin/organizacoes");
  await expect(page.getByRole("heading", { name: "Organizações", level: 1 })).toBeVisible();
  await expect(page.getByRole("cell", { name: /^Clínica Sorriso clinica-sorriso/ })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/admin/usuarios?q=plataforma");
  await expect(page.getByRole("heading", { name: "Usuários", level: 1 })).toBeVisible();
  await expect(page.getByText("plataforma@vendzen.test")).toBeVisible();
  await expectAccessible(page);

  await page.goto("/admin/organizacoes?q=nao-existe-nenhuma");
  await expect(page.getByText("Nenhuma organização encontrada")).toBeVisible();
});
