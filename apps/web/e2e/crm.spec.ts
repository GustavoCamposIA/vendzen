import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectAccessible, signIn, USERS } from "./helpers";

/**
 * Fase 2: funil/kanban, lead, contatos, importação (worker) e a API /v1 do CRM.
 * Cada teste cria os próprios dados com sufixo único, então roda de novo sem `db:reset`.
 */

const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const randomPhone = () => `11 9${String(Math.floor(10_000_000 + Math.random() * 89_999_999))}`;

/** CPF válido aleatório (o CPF é único por organização, então cada execução usa um novo). */
function randomCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  const digit = (len: number) => {
    const sum = d.slice(0, len).reduce((acc, n, i) => acc + n * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  d.push(digit(9));
  d.push(digit(10));
  return d.join("");
}
const formatCpf = (c: string) => `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}`;

/** Lead do seed no tenant B (o tenant A nunca pode vê-lo). */
const LEAD_B = "00000000-0000-4000-d000-0000000000b1";
const LEAD_A_AGENT = "00000000-0000-4000-d000-0000000000a1";

type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };

async function defaultPipeline(api: APIRequestContext) {
  const res = await api.get("/api/v1/pipelines");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as Envelope<Array<{ id: string; slug: string; is_default: boolean }>>;
  const pipeline = body.data.find((p) => p.is_default) ?? body.data[0]!;
  return pipeline;
}

async function createLeadViaApi(page: Page, title: string) {
  const pipeline = await defaultPipeline(page.request);
  const res = await page.request.post("/api/v1/leads", {
    data: { pipeline_id: pipeline.id, title, contact: { name: `Contato ${title}`, phone: randomPhone() }, value_cents: 150_000 },
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as Envelope<{ id: string }>;
  return { id: body.data.id, pipeline };
}

test.describe("funil e kanban", () => {
  test("cria lead pelo quadro, move pelo teclado e a etapa persiste", async ({ page }) => {
    await signIn(page, USERS.managerA);
    await page.goto("/crm/funil");
    await expect(page).toHaveURL(/\/crm\/funil\/atendimentos/);
    await expectAccessible(page);

    const title = `Lead E2E ${uid()}`;
    await page.getByRole("button", { name: "Novo paciente" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Título").fill(title);
    await dialog.getByLabel("Nome").fill(`Contato ${title}`);
    await dialog.getByRole("button", { name: "Criar" }).click();
    await expect(dialog).toBeHidden();

    const column = (name: string) => page.getByRole("listitem", { name: new RegExp(`^${name}:`) });
    await expect(column("Novo").getByRole("link", { name: title })).toBeVisible();

    // Alça de teclado: espaço pega, → vai para a próxima coluna, espaço solta. Cada passo
    // espera o anúncio do leitor de tela (é o que a pessoa ouve) antes da próxima tecla.
    const announcer = page.locator('[id^="DndLiveRegion"]');
    await page.getByRole("button", { name: `Mover ${title}` }).focus();
    await page.keyboard.press("Space");
    // "Pegou …" sai antes de o sensor de teclado ouvir as setas: espera o "… sobre Novo.".
    await expect(announcer).toHaveText(`${title} sobre Novo.`);
    await page.keyboard.press("ArrowRight");
    await expect(announcer).toHaveText(`${title} sobre Qualificado.`);
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/crm/funil/"));
    await page.keyboard.press("Space");
    await expect(announcer).toHaveText(`${title} solto em Qualificado.`);
    await saved;
    await expect(column("Qualificado").getByRole("link", { name: title })).toBeVisible();

    await expect(async () => {
      await page.reload();
      await expect(column("Qualificado").getByRole("link", { name: title })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
  });

  test("perder um lead exige motivo e entra na linha do tempo", async ({ page }) => {
    await signIn(page, USERS.managerA);
    const { id } = await createLeadViaApi(page, `Perda E2E ${uid()}`);
    await page.goto(`/crm/leads/${id}`);
    await expectAccessible(page);

    await page.getByLabel("Etapa").selectOption({ label: "Perdido" });
    await page.getByLabel("Motivo da perda").selectOption({ label: "Preço" });
    await page.getByRole("button", { name: "Confirmar perda" }).click();
    await expect(page.getByText("Marcado como perdido (Preço)")).toBeVisible();
    await expect(page.getByText("Motivo da perda: Preço")).toBeVisible();
  });
});

test.describe("contatos", () => {
  test("lista, detalhe e tarefas são acessíveis; CPF só aparece ao revelar", async ({ page }) => {
    await signIn(page, USERS.managerA);
    await page.goto("/crm/contatos");
    await expectAccessible(page);

    const name = `Contato E2E ${uid()}`;
    await page.getByRole("button", { name: "Novo contato" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nome").fill(name);
    const cpf = formatCpf(randomCpf());
    await dialog.getByLabel("CPF").fill(cpf);
    await dialog.getByRole("button", { name: "Criar" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expectAccessible(page);

    await expect(page.getByText(cpf)).toHaveCount(0);
    await page.getByRole("button", { name: "Mostrar" }).click();
    await expect(page.getByText(cpf)).toBeVisible();

    await page.goto("/crm/tarefas");
    await expectAccessible(page);
  });

  test("importa CSV: o worker processa e o contato aparece na lista", async ({ page }) => {
    await signIn(page, USERS.managerA);
    await page.goto("/crm/contatos/importar");
    await expectAccessible(page);

    const name = `Importado E2E ${uid()}`;
    const csv = `nome;telefone;email\n${name};${randomPhone()};imp-${uid()}@exemplo.test\n`;
    await page.getByLabel("Arquivo").setInputFiles({ name: "contatos.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByRole("button", { name: "Continuar" }).click();
    await expect(page.getByRole("heading", { name: "Importar contatos.csv" })).toBeVisible();
    await expectAccessible(page);

    await page.getByRole("button", { name: "Importar 1 linha" }).click();
    await expect(page.getByText("Concluída")).toBeVisible({ timeout: 45_000 });

    await page.goto(`/crm/contatos?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("link", { name })).toBeVisible();
  });
});

test.describe("configurações do CRM", () => {
  test("funis, campos e empresas são acessíveis", async ({ page }) => {
    await signIn(page, USERS.adminA);
    for (const path of ["/configuracoes/funis", "/configuracoes/campos", "/crm/empresas"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectAccessible(page);
    }
    await page.goto("/configuracoes/funis");
    await page.getByRole("link", { name: "Atendimentos" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Atendimentos" })).toBeVisible();
    await expectAccessible(page);
  });
});

test.describe("API /v1 do CRM", () => {
  test("contato, lead, quadro, mover (perda exige motivo) e notas", async ({ page }) => {
    await signIn(page, USERS.managerA);
    const api = page.request;
    const suffix = uid();
    const cpf = randomCpf();

    const contactRes = await api.post("/api/v1/contacts", {
      data: { name: `API ${suffix}`, phone: randomPhone(), cpf },
      headers: { "Idempotency-Key": `contato-${suffix}` },
    });
    expect(contactRes.status()).toBe(201);
    const contact = (await contactRes.json()) as Envelope<Record<string, unknown> & { id: string }>;
    expect(contact.data).not.toHaveProperty("cpf_enc");
    expect(contact.data).not.toHaveProperty("cpf_hash");

    const pipeline = await defaultPipeline(api);
    const leadRes = await api.post("/api/v1/leads", {
      data: { pipeline_id: pipeline.id, title: `Lead API ${suffix}`, contact_id: contact.data.id, value_cents: 99_000 },
    });
    expect(leadRes.status()).toBe(201);
    const lead = (await leadRes.json()) as Envelope<{ id: string }>;

    const boardRes = await api.get(`/api/v1/pipelines/${pipeline.id}/board?q=${encodeURIComponent(`Lead API ${suffix}`)}`);
    expect(boardRes.status()).toBe(200);
    const board = (await boardRes.json()) as Envelope<{
      stages: Array<{ id: string; is_lost: boolean }>;
      leads: Array<{ id: string; value_cents: number }>;
      loss_reasons: Array<{ id: string }>;
    }>;
    expect(board.data.leads.map((l) => l.id)).toEqual([lead.data.id]);
    expect(board.data.leads[0]!.value_cents).toBe(99_000);

    const lost = board.data.stages.find((s) => s.is_lost)!;
    const noReason = await api.post(`/api/v1/leads/${lead.data.id}/move`, { data: { stage_id: lost.id } });
    expect(noReason.status()).toBe(422);
    expect(((await noReason.json()) as Envelope<unknown>).error?.code).toBe("validation_failed");

    const moved = await api.post(`/api/v1/leads/${lead.data.id}/move`, {
      data: { stage_id: lost.id, lost_reason_id: board.data.loss_reasons[0]!.id },
    });
    expect(moved.status()).toBe(200);
    expect(((await moved.json()) as Envelope<{ status: string }>).data.status).toBe("lost");

    const note = await api.post(`/api/v1/leads/${lead.data.id}/notes`, { data: { body: "Nota pela API" } });
    expect(note.status()).toBe(201);

    const detail = (await (await api.get(`/api/v1/leads/${lead.data.id}`)).json()) as Envelope<{
      status: string;
      notes: Array<{ body: string }>;
      activities: Array<{ type: string }>;
    }>;
    expect(detail.data.status).toBe("lost");
    expect(detail.data.notes.map((n) => n.body)).toContain("Nota pela API");
    expect(detail.data.activities.length).toBeGreaterThan(0);

    const revealed = (await (await api.get(`/api/v1/contacts/${contact.data.id}/cpf`)).json()) as Envelope<{ cpf: string }>;
    expect(revealed.data.cpf).toBe(cpf);
  });

  test("atendente: sem apagar lead, sem ver o outro tenant; filtro blocked=false funciona", async ({ page }) => {
    await signIn(page, USERS.agentA);
    const api = page.request;

    const del = await api.delete(`/api/v1/leads/${LEAD_A_AGENT}`);
    expect(del.status()).toBe(403);

    const other = await api.get(`/api/v1/leads/${LEAD_B}`);
    expect(other.status()).toBe(404);

    const list = await api.get("/api/v1/contacts?blocked=false&limit=5");
    expect(list.status()).toBe(200);
    const body = (await list.json()) as Envelope<Array<{ blocked_at: string | null }>>;
    expect(body.data.every((c) => c.blocked_at === null)).toBe(true);
  });
});
