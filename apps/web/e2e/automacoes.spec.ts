import { expect, test } from "@playwright/test";
import { closeTestDb, getTestDb } from "@leadify/db/testing";
import { expectAccessible, signIn, USERS } from "./helpers";
import { prepareChannel, resetChannel, SEED_CHANNEL_A, startFakeWaha, workersListening } from "./waha";

/**
 * Fase 5: captação e automações. Critério do MVP — o formulário do site cria contato e
 * lead sem duplicar e a automação "Boas-vindas ao lead do site" (seed) manda a mensagem
 * pelo WhatsApp (WAHA falso), com a execução visível em Atividade.
 */

const SEED_SOURCE_A = "00000000-0000-4000-f900-0000000000a1";
const SEED_RULE_A = "00000000-0000-4000-fa00-0000000000a1";
const SEED_TOKEN_A = "cap_seed_sorriso";
const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomDigits = () => `119${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await getTestDb().updateTable("automation_rules").set({ status: "pausada", channel_session_id: null }).where("id", "=", SEED_RULE_A).execute();
  await resetChannel();
  await closeTestDb();
});

test("gerente navega por automações, captação e atividade", async ({ page }) => {
  await signIn(page, USERS.managerA);
  await page.goto("/canais/automacoes");
  await expect(page.getByRole("heading", { name: "Webhooks e automações" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Boas-vindas ao lead do site" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: "Receber dados" }).click();
  await expect(page.getByRole("link", { name: "Formulário do site" })).toBeVisible();
  await expectAccessible(page);

  // Nova fonte: a URL aparece uma vez no próprio diálogo.
  await page.getByRole("button", { name: "Nova fonte" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill(`Landing ${uid()}`);
  await dialog.getByLabel("Tipo").selectOption("webhook");
  await dialog.getByRole("button", { name: "Criar fonte" }).click();
  await expect(dialog.getByText("Fonte criada: copie a URL agora")).toBeVisible();
  await expect(dialog.getByText(/\/api\/capture\/cap_/)).toBeVisible();
  await dialog.getByRole("button", { name: "Pronto" }).click();

  await page.getByRole("link", { name: "Formulário do site" }).click();
  await expect(page.getByRole("heading", { name: "Formulário do site" })).toBeVisible();
  await expectAccessible(page);

  await page.goto("/canais/automacoes/atividade");
  await expect(page.getByText("Cada vez que uma automação rodou para um contato")).toBeVisible();
  await expectAccessible(page);

  // Atendente não chega na seção.
  await page.context().clearCookies();
  await signIn(page, USERS.agentA);
  // Com streaming o status pode já ter saído 200 quando o `forbidden()` dispara: confere a tela.
  await page.goto("/canais/automacoes");
  await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
});

test("formulário do site → contato, lead e boas-vindas no WhatsApp", async ({ page, request }) => {
  test.skip((await workersListening()) > 1, "Outro worker escuta a fila (pnpm dev?). Pare-o para não enviar pelo WhatsApp de verdade.");
  await prepareChannel();
  // A regra manda pelo número do seed (o do WAHA falso), nunca por outro conectado.
  await getTestDb().updateTable("automation_rules").set({ channel_session_id: SEED_CHANNEL_A }).where("id", "=", SEED_RULE_A).execute();
  const fake = await startFakeWaha();
  try {
    await signIn(page, USERS.managerA);
    await page.goto("/canais/automacoes");
    const row = page.getByRole("row", { name: /Boas-vindas ao lead do site/ });
    await row.getByRole("button", { name: "Ativar" }).click();
    await expect(row.getByText("Ativa", { exact: true })).toBeVisible();

    const name = `Maria Captada ${uid()}`;
    const phone = randomDigits();
    const send = () =>
      request.post(`/api/capture/${SEED_TOKEN_A}`, {
        form: { nome: name, telefone: phone, email: `${uid()}@exemplo.com`, mensagem: "Quero agendar", consentimento: "sim", _hp: "", _t: String(Date.now() - 10_000) },
        headers: { "idempotency-key": `e2e-${phone}` },
      });
    const first = await send();
    expect(first.status()).toBe(202);
    // Mesmo envio de novo (mesma chave) não duplica.
    expect((await send()).status()).toBe(200);

    const db = getTestDb();
    await expect
      .poll(async () => (await db.selectFrom("webhook_lead_captures").select("status").where("source_id", "=", SEED_SOURCE_A).where("fields", "@>", JSON.stringify({ name })).execute()).map((c) => c.status), {
        timeout: 30_000,
      })
      .toEqual(["processado"]);

    const contact = await db.selectFrom("contacts").select(["id", "tags"]).where("name", "=", name).executeTakeFirstOrThrow();
    const leads = await db.selectFrom("leads").select("id").where("contact_id", "=", contact.id).execute();
    expect(leads).toHaveLength(1);

    // A automação marcou a tag e mandou a mensagem pelo WAHA falso.
    await expect.poll(() => fake.calls.filter((c) => c.path.startsWith("/api/send") && String(c.body?.chatId ?? "").includes(phone)).length, { timeout: 45_000 }).toBe(1);
    const sent = fake.calls.find((c) => c.path.startsWith("/api/send"))!;
    expect(String(sent.body?.text)).toContain(`Olá, ${name.split(" ")[0]}!`);
    expect((await db.selectFrom("contacts").select("tags").where("id", "=", contact.id).executeTakeFirstOrThrow()).tags).toContain("boas-vindas");

    await page.goto("/canais/automacoes/atividade");
    const run = page.getByRole("row", { name: new RegExp(name) });
    await expect(run.getByText("Concluída")).toBeVisible({ timeout: 15_000 });
    await run.getByRole("link").first().click();
    await expect(page.getByText("2. Enviar WhatsApp")).toBeVisible();
    await expectAccessible(page);

    await page.goto("/canais/automacoes/atividade?aba=recebidos");
    await expect(page.getByRole("row", { name: new RegExp(name) })).toBeVisible();
    await expectAccessible(page);
  } finally {
    await fake.close();
  }
});
