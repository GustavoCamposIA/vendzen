import { expect, test } from "@playwright/test";
import { closeTestDb } from "@leadify/db/testing";
import { expectAccessible, signIn, USERS } from "./helpers";
import { postWebhook, prepareChannel, resetChannel, startFakeWaha, workersListening } from "./waha";

/**
 * Fase 3a: webhook assinado do WAHA → inbox em tempo real (< 2 s), resposta chegando ao
 * WAHA falso, Conexões e axe. Usa a conexão "Recepção" do seed com um segredo conhecido.
 */

const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomDigits = () => `55119${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await resetChannel();
  await closeTestDb();
});

test("mensagem recebida aparece na inbox em menos de 2 s e a resposta chega ao WhatsApp", async ({ page, request }) => {
  const ch = await prepareChannel();
  const fake = await startFakeWaha();
  try {
    await signIn(page, USERS.agentA);
    // A conexão de tempo real precisa estar aberta antes de medir.
    const sse = page.waitForResponse((r) => r.url().includes("/api/realtime"));
    await page.goto("/atendimento");
    expect((await sse).status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Atendimento" })).toBeVisible();
    await expectAccessible(page);

    // Assinatura errada é recusada (e a rota já fica compilada no `next dev` antes de medir).
    const forged = await request.post(`/api/webhooks/waha/${ch.channelId}`, {
      data: "{}",
      headers: { "content-type": "application/json", "x-webhook-hmac": "00" },
    });
    expect(forged.status()).toBe(401);

    const name = `Cliente E2E ${uid()}`;
    const phone = randomDigits();
    const chatId = `${phone}@c.us`;
    const started = Date.now();
    const res = await postWebhook(request, ch, "message.any", {
      id: `false_${chatId}_IN${uid()}`,
      timestamp: Math.floor(Date.now() / 1000),
      from: chatId,
      fromMe: false,
      source: "app",
      body: "Oi! Vocês abrem sábado?",
      hasMedia: false,
      _data: { Info: { PushName: name } },
    });
    expect(res.status()).toBe(200);
    await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible({ timeout: 2_000 });
    const elapsed = Date.now() - started;
    test.info().annotations.push({ type: "latência inbound", description: `${elapsed} ms` });
    expect(elapsed).toBeLessThan(2_000);


    await page.getByRole("link", { name: new RegExp(name) }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const thread = page.getByRole("region", { name: `Conversa com ${name}` });
    await expect(thread.getByText("Oi! Vocês abrem sábado?")).toBeVisible();
    await page.getByRole("button", { name: "Assumir" }).click();
    await expect(thread.getByText(/Com você/)).toBeVisible();
    await expectAccessible(page);

    // Responder: só dá para verificar o WAHA falso se o único worker for o do Playwright.
    test.skip(
      (await workersListening()) > 1,
      "Outro worker escuta a fila (pnpm dev?). Pare-o para testar o envio contra o WAHA falso.",
    );
    await page.getByRole("textbox", { name: "Mensagem" }).fill("Abrimos sim, das 8h às 12h.");
    await page.getByRole("textbox", { name: "Mensagem" }).press("Enter");
    await expect(thread.getByText("Abrimos sim, das 8h às 12h.")).toBeVisible();
    await expect
      .poll(() => fake.calls.find((c) => c.path === "/api/sendText" && c.body?.chatId === chatId)?.body, { timeout: 10_000 })
      .toMatchObject({ chatId, text: "Abrimos sim, das 8h às 12h.", session: ch.session });
    await expect(thread.getByTitle("Enviada").last()).toBeVisible({ timeout: 5_000 });
  } finally {
    await fake.close();
  }
});

test("leitor vê a inbox sem campo de envio", async ({ page }) => {
  await signIn(page, USERS.viewerA);
  await page.goto("/atendimento");
  await page.getByRole("link", { name: /Marina Costa/ }).click();
  await expect(page.getByText("Seu papel só permite ler as conversas.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Mensagem" })).toHaveCount(0);
});

test("Conexões: admin vê o número e as ações; acessível", async ({ page }) => {
  await signIn(page, USERS.adminA);
  await page.goto("/canais/conexoes");
  await expect(page.getByRole("heading", { name: "Conexões" })).toBeVisible();
  await expect(page.getByText("Recepção")).toBeVisible();
  await expect(page.getByRole("button", { name: "Conectar número" })).toBeVisible();
  await expectAccessible(page);
});

test("API /v1 da inbox: lista, mensagens, envio idempotente e PATCH; conexões só para admin", async ({ page }) => {
  await signIn(page, USERS.agentA);
  const api = page.request;
  const list = await api.get("/api/v1/conversations?scope=all&limit=50");
  expect(list.status()).toBe(200);
  const body = (await list.json()) as { data: Array<{ id: string; contact_name: string }> };
  const marina = body.data.find((c) => c.contact_name === "Marina Costa");
  expect(marina).toBeTruthy();
  // José está com o gerente: o atendente não vê (carteira).
  expect(body.data.some((c) => c.contact_name === "José Pereira")).toBe(false);

  const msgs = await api.get(`/api/v1/conversations/${marina!.id}/messages?limit=10`);
  expect(msgs.status()).toBe(200);
  expect(((await msgs.json()) as { data: unknown[] }).data.length).toBeGreaterThan(0);

  const key = `e2e-${uid()}`;
  const send = () =>
    api.post(`/api/v1/conversations/${marina!.id}/messages`, { data: { body: `Via API ${key}` }, headers: { "Idempotency-Key": key } });
  const first = await send();
  expect(first.status()).toBe(202);
  const second = await send();
  expect(((await second.json()) as { data: { id: string } }).data.id).toBe(((await first.json()) as { data: { id: string } }).data.id);

  const patch = await api.patch(`/api/v1/conversations/${marina!.id}`, { data: { mark_read: true } });
  expect(patch.status()).toBe(200);

  expect((await api.get("/api/v1/channel-sessions")).status()).toBe(403);
});
