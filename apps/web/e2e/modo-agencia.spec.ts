import { expect, test } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Modo agência (Fase 12, ADR 0043): hub de modelos (instala o pacote na empresa B), resultados do
 * mês com o link do cliente (sem login), campanhas e o console de clínicas da plataforma.
 * Não liga nada no WhatsApp: os agentes nascem em rascunho e os follow-ups pausados.
 */

test("hub: o admin instala o pacote de estética e vê o checklist", async ({ page }) => {
  await signIn(page, USERS.adminB);
  await page.goto("/ia/hub");
  await expect(page.getByRole("heading", { name: "Hub de modelos", level: 1 })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/ia/hub/estetica");
  await expect(page.getByRole("heading", { name: /Instalar: Clínica de estética/, level: 1 })).toBeVisible();
  await page.getByLabel("Nome da clínica").fill("Clínica Horizonte Estética");
  await page.getByLabel("Cidade e bairro").fill("Curitiba, Batel");
  await page.getByLabel("Endereço completo").fill("Rua das Flores, 100");
  await page.getByLabel("Horário de funcionamento").fill("Segunda a sexta, 9h às 18h");
  await page.getByLabel("Profissional responsável").fill("Dra. Ana Lima, CRM-PR 123456");
  await page.getByLabel("Procedimentos e faixas de preço").fill("Limpeza de pele: a partir de R$ 180");
  await page.getByLabel("Como funciona a avaliação").fill("Avaliação presencial de 40 min, R$ 100.");
  await page.getByLabel("Formas de pagamento").fill("Pix e cartão");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Instalar pacote" }).click();

  await page.waitForURL(/\/ia\/hub\?instalado=1/);
  await expect(page.getByText("Pacote instalado.")).toBeVisible();
  await expect(page.getByText(/Regras de saúde ligadas/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Publicar todos (5)" })).toBeVisible();
  await expect(page.getByText("Confirmação e recuperação de agenda").first()).toBeVisible();
  await expectAccessible(page);
});

test("resultados: o gerente vê o mês e o cliente abre o relatório pelo link", async ({ page, browser }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/analise/resultados");
  await expect(page.getByRole("heading", { name: "Resultados", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Agenda" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Relatório para o cliente" }).click();
  const link = page.getByLabel("Link do relatório (vale 30 dias)");
  await expect(link).toHaveValue(/\/relatorio\/.+\?e=\d+&t=[0-9a-f]+$/);
  const url = await link.inputValue();

  // O cliente não tem login: outra sessão do navegador, sem cookie.
  const guest = await browser.newContext();
  const pg = await guest.newPage();
  await pg.goto(url);
  await expect(pg.getByRole("heading", { name: /^Relatório de / })).toBeVisible();
  await expect(pg.getByText("Clínica Sorriso")).toBeVisible();
  await expectAccessible(pg);
  // Mexeu no link: não abre.
  await pg.goto(url.replace(/t=[0-9a-f]{4}/, "t=0000"));
  await expect(pg.getByRole("heading", { name: "Link inválido ou vencido" })).toBeVisible();
  await guest.close();
});

test("campanhas: o gerente cria uma campanha com o texto pronto do anúncio", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/analise/campanhas");
  await expect(page.getByRole("heading", { name: "Campanhas", level: 1 })).toBeVisible();
  await expect(page.getByText("Clareamento dezembro", { exact: true })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Nova campanha" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill("Botox E2E");
  await dialog.getByLabel("Código").fill("#Botox E2E");
  await dialog.getByLabel("Investimento (R$)").fill("1.200,00");
  await dialog.getByRole("button", { name: "Criar campanha" }).click();
  await expect(page.getByText("Campanha criada.")).toBeVisible();
  await expect(page.getByText("#botox-e2e", { exact: true })).toBeVisible();
  await expect(page.getByText("Olá! Vi o anúncio e quero saber mais. #botox-e2e", { exact: false })).toBeVisible();
  await expectAccessible(page);
});

test("console de clínicas: a agência vê a carteira com números e alertas", async ({ page }) => {
  await signIn(page, USERS.platform);
  await page.goto("/admin/clientes");
  await expect(page.getByRole("heading", { name: "Clínicas", level: 1 })).toBeVisible();
  const clinics = page.getByRole("list", { name: "Clínicas" });
  await expect(clinics.getByRole("heading", { name: "Clínica Sorriso" })).toBeVisible();
  await expect(clinics.getByRole("heading", { name: "Imobiliária Horizonte" })).toBeVisible();
  await expectAccessible(page);
});
