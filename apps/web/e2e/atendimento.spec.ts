import { expect, test, type Page } from "@playwright/test";
import { sql } from "@leadify/db";
import { closeTestDb, getTestDb } from "@leadify/db/testing";
import { expectAccessible, signIn, USERS } from "./helpers";
import { postWebhook, prepareChannel, resetChannel } from "./waha";

/**
 * Fase 3b: operação do atendimento. Nota interna, resposta rápida, rascunho, transferência
 * com motivo, rodízio (worker) e as telas de configuração, com axe.
 */

const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomDigits = () => `55119${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;
const AGENT_A = "00000000-0000-4000-a000-0000000000a3";

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await resetChannel();
  await closeTestDb();
});

/**
 * Conversas criadas pelos testes (rodízio e inbox) ficam na fila do setor ou com a atendente.
 * Como a fila é atendida da mais antiga para a mais nova, as que sobraram de execuções
 * anteriores ocupariam a capacidade dela (5) antes da conversa do teste. Resolve todas
 * para o teste rodar de novo sem `db:reset`.
 */
async function resolveTestConversations() {
  await sql`
    update conversations c set status = 'resolved', resolved_at = now()
    from contacts ct
    where ct.id = c.contact_id
      and (ct.name like 'Rodízio %' or ct.name like 'Cliente E2E %')
      and c.status in ('open', 'pending')
  `.execute(getTestDb());
}

async function openMarina(page: Page) {
  await page.goto("/atendimento");
  await page.getByRole("link", { name: /Marina Costa/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Marina Costa" })).toBeVisible();
  return page.getByRole("region", { name: "Conversa com Marina Costa" });
}

test("nota interna, resposta rápida e rascunho no campo de mensagem", async ({ page }) => {
  await signIn(page, USERS.agentA);
  const thread = await openMarina(page);
  const box = page.getByRole("textbox", { name: "Mensagem" });

  // "/" abre as respostas rápidas; Enter aplica com as variáveis trocadas.
  await box.fill("/ol");
  await expect(page.getByRole("listbox", { name: "Respostas rápidas" })).toBeVisible();
  await expectAccessible(page);
  await box.press("Enter");
  await expect(box).toHaveValue(/^Olá, Marina!/);

  // Rascunho: sobrevive a recarregar a página.
  const draft = `Rascunho ${uid()}`;
  await box.fill(draft);
  await page.waitForTimeout(1_500);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Mensagem" })).toHaveValue(draft);

  // Nota interna: aparece na linha do tempo e substitui o rascunho.
  await page.getByRole("button", { name: "Nota interna" }).click();
  const note = page.getByRole("textbox", { name: "Nota interna" });
  const text = `Ligar depois das 14h ${uid()}`;
  await note.fill(text);
  await note.press("Enter");
  await expect(thread.getByText(text)).toBeVisible();
  await expect(thread.getByText(/Nota interna · você/).last()).toBeVisible();
  await expect(note).toHaveValue("");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Mensagem" })).toHaveValue("");
});

test("transferir com motivo fica no histórico; o gerente devolve pela API", async ({ page, browser }) => {
  await signIn(page, USERS.agentA);
  const thread = await openMarina(page);
  const reason = `Cliente pediu o gerente ${uid()}`;

  await page.getByRole("button", { name: "Transferir" }).click();
  const dialog = page.getByRole("dialog", { name: "Transferir conversa" });
  await dialog.getByLabel("Para quem").selectOption({ label: "Gabriel Gerente (Sorriso) (offline)" });
  await dialog.getByLabel("Motivo (opcional)").fill(reason);
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Transferir" }).click();
  await expect(page.getByText("Conversa transferida.")).toBeVisible();
  await expect(thread.getByText(new RegExp(`transferiu para Gabriel Gerente.*${reason}`))).toBeVisible();
  await expect(thread.getByText(/Com Gabriel Gerente/).first()).toBeVisible();

  // Devolve para a atendente (o seed volta ao normal para os outros testes).
  const ctx = await browser.newContext();
  const manager = await ctx.newPage();
  await signIn(manager, USERS.managerA);
  const list = await manager.request.get("/api/v1/conversations?scope=all&limit=50");
  const marina = ((await list.json()) as { data: Array<{ id: string; contact_name: string }> }).data.find(
    (c) => c.contact_name === "Marina Costa",
  )!;
  const res = await manager.request.post(`/api/v1/conversations/${marina.id}/assign`, {
    data: { user_id: AGENT_A, reason: "Devolvendo (E2E)" },
  });
  expect(res.status()).toBe(200);
  const notes = await manager.request.get(`/api/v1/conversations/${marina.id}/notes`);
  expect(notes.status()).toBe(200);
  await ctx.close();
});

test("rodízio: conversa nova do setor vai para a atendente disponível", async ({ page, request }) => {
  const ch = await prepareChannel();
  await resolveTestConversations();
  await signIn(page, USERS.agentA);
  await page.goto("/atendimento");
  const status = page.getByLabel("Meu status");
  await status.selectOption("online");
  await expect(status).toHaveValue("online");
  try {
    const name = `Rodízio ${uid()}`;
    const chatId = `${randomDigits()}@c.us`;
    const res = await postWebhook(request, ch, "message.any", {
      id: `false_${chatId}_RR${uid()}`,
      timestamp: Math.floor(Date.now() / 1000),
      from: chatId,
      fromMe: false,
      source: "app",
      body: "Quero agendar uma avaliação",
      hasMedia: false,
      _data: { Info: { PushName: name } },
    });
    expect(res.status()).toBe(200);
    const item = page.getByRole("link", { name: new RegExp(name) });
    await expect(item).toBeVisible({ timeout: 10_000 });
    await expect(item).toContainText(/Com Alice Atendente/, { timeout: 10_000 });
    await item.click();
    await expect(page.getByText(/Distribuída para Alice Atendente.*Rodízio automático/)).toBeVisible();
  } finally {
    // Offline de novo: os outros testes esperam conversas novas sem responsável.
    await page.getByLabel("Meu status").selectOption("offline");
    await expect(page.getByLabel("Meu status")).toHaveValue("offline");
    await resolveTestConversations();
  }
});

test("configurações: setores e respostas rápidas (gerente); proteção do número (admin)", async ({ page, browser }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/configuracoes/setores");
  await expect(page.getByRole("heading", { name: "Setores e distribuição" })).toBeVisible();
  await expect(page.getByText("Comercial")).toBeVisible();
  await expect(page.getByRole("cell", { name: /Alice Atendente/ })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/configuracoes/respostas-rapidas");
  await expect(page.getByRole("heading", { name: "Respostas rápidas" })).toBeVisible();
  const shortcut = `e2e${uid()}`.slice(0, 20).toLowerCase();
  await page.getByRole("button", { name: "Nova resposta" }).click();
  const dialog = page.getByRole("dialog", { name: "Nova resposta rápida" });
  await dialog.getByLabel("Atalho").fill(shortcut);
  await dialog.getByLabel("Título").fill("Teste E2E");
  await dialog.getByLabel("Texto").fill("Olá, {{contato.primeiro_nome}}!");
  await dialog.getByRole("button", { name: "Criar" }).click();
  await expect(page.getByText("Resposta criada.")).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(shortcut) });
  await expect(row).toBeVisible();
  await expectAccessible(page);
  page.once("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "Excluir" }).click();
  await expect(row).toHaveCount(0);

  // Atendente não administra (a tela exige a permissão).
  const ctx = await browser.newContext();
  const agent = await ctx.newPage();
  await signIn(agent, USERS.agentA);
  // Com streaming (loading.tsx) o status já saiu 200 quando o `forbidden()` dispara: confere a tela.
  for (const path of ["/configuracoes/setores", "/configuracoes/respostas-rapidas"]) {
    await agent.goto(path);
    await expect(agent.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
  }
  await expect(agent.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Setores e distribuição" })).toHaveCount(0);
  await ctx.close();

  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await signIn(admin, USERS.adminA);
  await admin.goto("/canais/conexoes");
  await expect(admin.getByText("Descadastro (STOP)")).toBeVisible();
  await admin.getByRole("button", { name: "Proteção" }).first().click();
  await expect(admin.getByRole("dialog", { name: /Proteção do número/ })).toBeVisible();
  await expect(admin.getByLabel("Por hora")).toHaveValue("60");
  await expectAccessible(admin);
  await adminCtx.close();
});
