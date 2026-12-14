import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Catálogo e propostas (Fase 14, ADR 0045): o gerente cadastra um item; o atendente monta a
 * proposta pela ficha do contato; o cliente abre o link (sem login) e aceita.
 * Não envia nada pelo WhatsApp: o aceite usa a proposta já enviada do seed.
 */

test("catálogo: o gerente cadastra um item", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/crm/catalogo");
  await expect(page.getByRole("heading", { name: "Catálogo", level: 1 })).toBeVisible();
  await expectAccessible(page);
  const name = `Manutenção ${Date.now()}`;
  await page.getByRole("button", { name: "Novo item" }).click();
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("Preço (R$)").fill("250,00");
  await page.getByRole("button", { name: "Criar item" }).click();
  await expect(page.getByText("Item criado.")).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("R$ 250,00");
});

test("proposta: o atendente monta pela ficha do contato", async ({ page }) => {
  await signIn(page, USERS.agentA);
  await page.goto("/crm/contatos/00000000-0000-4000-c000-0000000000a1");
  await page.getByRole("button", { name: "Nova proposta" }).click();
  await page.waitForURL(/\/crm\/propostas\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: /^Proposta #\d+$/, level: 1 })).toBeVisible();

  await page.getByLabel("Item", { exact: true }).selectOption({ label: "Clareamento a laser · R$ 1.200,00" });
  await page.getByLabel("Quantidade").first().fill("2");
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(page.getByText("Item adicionado.").first()).toBeVisible();

  await page.getByLabel("Descrição").fill("Taxa de material");
  await page.getByLabel("Preço unitário (R$)").fill("80,00");
  await page.getByRole("button", { name: "Adicionar item avulso" }).click();
  const items = page.getByRole("table", { name: "Itens da proposta" });
  await expect(items).toContainText("Taxa de material");
  await expect(items.getByRole("row", { name: /^Total/ })).toContainText("R$ 2.480,00");

  await page.getByLabel("Desconto (R$)").fill("80");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(items.getByRole("row", { name: /^Total/ })).toContainText("R$ 2.400,00");
  await expect(page.getByRole("link", { name: "Baixar PDF" })).toHaveAttribute("href", /\/pdf$/);
  await expectAccessible(page);

  const pdf = await page.request.get(`${page.url()}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
});

test("proposta: o cliente abre o link sem login e aceita; quem criou recebe aviso", async ({ page, browser }) => {
  await signIn(page, USERS.agentA);
  await page.goto("/crm/propostas/00000000-0000-4000-fe00-0000000000a1");
  const link = await page.getByRole("link", { name: "Ver como o cliente" }).getAttribute("href");
  expect(link).toMatch(/\/proposta\/00000000-0000-4000-fe00-0000000000a1\?t=[0-9a-f]{40}$/);

  const client = await browser.newContext();
  const cp = await client.newPage();
  await cp.goto(link!);
  await expect(cp.getByRole("heading", { name: /Proposta #1 · Implante e clareamento/ })).toBeVisible();
  await expect(cp.getByText("R$ 6.700,00")).toBeVisible();
  await expectAccessible(cp);
  await cp.getByRole("button", { name: "Aceitar proposta" }).click();
  await expect(cp.getByText("Resposta registrada. Obrigado!")).toBeVisible();

  // Link adulterado não abre.
  await cp.goto(link!.replace(/t=[0-9a-f]{4}/, "t=0000"));
  await expect(cp.getByRole("heading", { name: "Proposta não encontrada" })).toBeVisible();
  await client.close();

  await page.reload();
  await expect(page.getByText("Aceita", { exact: true }).first()).toBeVisible();
  await page.goto("/avisos");
  await expect(page.getByText("Proposta #1 aceita")).toBeVisible();
});
