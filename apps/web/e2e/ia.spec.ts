import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@leadify/db/testing";
import { expectAccessible, signIn, USERS } from "./helpers";
import { postWebhook, prepareChannel, resetChannel, SEED_CHANNEL_A, startFakeWaha, workersListening } from "./waha";

/**
 * Fase 4a: agente de IA. Usa o agente publicado do seed ("Assistente da clínica") com a
 * credencial do provedor falso (sem chave real, ADR 0016): testar na tela, responder no
 * WhatsApp, passar para a equipe, devolver e assumir.
 */

const SEED_AGENT_A = "00000000-0000-4000-f500-0000000000a1";
const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomDigits = () => `55119${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await getTestDb().updateTable("channel_sessions").set({ default_ai_agent_id: null }).where("id", "=", SEED_CHANNEL_A).execute();
  await getTestDb().updateTable("ai_agents").set({ reply_delay_seconds: 8 }).where("id", "=", SEED_AGENT_A).execute();
  await resetChannel();
  await closeTestDb();
});

test("gerente testa o agente na tela antes de publicar", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/ia/agentes");
  await expect(page.getByRole("heading", { name: "Agentes de IA" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Assistente da clínica" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Assistente da clínica" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("tab", { name: "Testar" }).click();
  await page.getByRole("textbox", { name: "Mensagem do cliente" }).fill("Olá, tudo bem?");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByText("Olá! Sou o assistente de teste. Você disse: Olá, tudo bem?")).toBeVisible({ timeout: 15_000 });
  await expectAccessible(page);

  // A execução de teste aparece em Execuções, com custo.
  await page.goto("/ia/execucoes?is_test=true");
  await expect(page.getByRole("cell", { name: "Teste" }).first()).toBeVisible();
  await expectAccessible(page);
  await page.goto("/ia/uso");
  await expect(page.getByRole("heading", { name: "Uso e orçamento da IA" })).toBeVisible();
  await expectAccessible(page);
});

test("a IA responde no WhatsApp, passa para a equipe, volta e é assumida", async ({ page, request }) => {
  test.skip((await workersListening()) > 1, "Outro worker escuta a fila (pnpm dev?). Pare-o para testar a IA contra o WAHA falso.");
  const ch = await prepareChannel();
  await getTestDb().updateTable("ai_agents").set({ reply_delay_seconds: 0 }).where("id", "=", SEED_AGENT_A).execute();
  await getTestDb().updateTable("channel_sessions").set({ default_ai_agent_id: SEED_AGENT_A }).where("id", "=", SEED_CHANNEL_A).execute();
  const fake = await startFakeWaha();
  try {
    await signIn(page, USERS.managerA);
    const sse = page.waitForResponse((r) => r.url().includes("/api/realtime"));
    await page.goto("/atendimento");
    expect((await sse).status()).toBe(200);

    const name = `Cliente IA ${uid()}`;
    const chatId = `${randomDigits()}@c.us`;
    const inbound = (body: string) =>
      postWebhook(request, ch, "message.any", {
        id: `false_${chatId}_IN${uid()}`,
        timestamp: Math.floor(Date.now() / 1000),
        from: chatId,
        fromMe: false,
        source: "app",
        body,
        hasMedia: false,
        _data: { Info: { PushName: name } },
      });

    expect((await inbound("Oi! Quais os horários?")).status()).toBe(200);
    await page.getByRole("link", { name: new RegExp(name) }).click();
    // Primeira abertura da conversa compila a rota no `next dev`.
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 60_000 });
    const thread = page.getByRole("region", { name: `Conversa com ${name}` });
    await expect(thread.getByText(/Com a IA \(Assistente da clínica\)/)).toBeVisible();

    const reply = "Olá! Sou o assistente de teste. Você disse: Oi! Quais os horários?";
    await expect(thread.getByText(reply)).toBeVisible({ timeout: 20_000 });
    await expect(thread.getByRole("link", { name: "IA" }).first()).toBeVisible();
    await expect
      .poll(() => fake.calls.find((c) => c.path === "/api/sendText" && c.body?.chatId === chatId)?.body, { timeout: 15_000 })
      .toMatchObject({ chatId, text: reply });
    await expectAccessible(page);

    // Pedido de humano: a IA avisa, passa para a equipe e abre um caso.
    expect((await inbound("Quero falar com um atendente humano")).status()).toBe(200);
    await expect(thread.getByText("Certo! Vou chamar uma pessoa da equipe para continuar com você.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Assistente da clínica passou para a equipe:")).toBeVisible();
    // O aviso também chega ao WhatsApp (e não sobra envio pendente para o próximo teste).
    await expect
      .poll(() => fake.calls.filter((c) => c.path === "/api/sendText" && c.body?.chatId === chatId).length, { timeout: 15_000 })
      .toBe(2);
    await expect(thread.getByText(/Sem responsável/)).toBeVisible();
    await expectAccessible(page);
    await page.getByRole("button", { name: "Caso resolvido" }).click();
    await expect(page.getByText("Assistente da clínica passou para a equipe:")).toBeHidden();

    // Devolver para a IA e assumir de novo.
    await page.getByRole("button", { name: "Devolver para a IA" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Devolver" }).click();
    await expect(thread.getByText(/Com a IA \(Assistente da clínica\)/)).toBeVisible();
    await page.getByRole("button", { name: "Assumir da IA" }).click();
    await expect(thread.getByText(/Com você/)).toBeVisible();
  } finally {
    await fake.close();
  }
});
