import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { USERS, expectAccessible, signIn } from "./helpers";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";

async function createToken(page: Page, role: "viewer" | "agent" | "manager") {
  await page.goto("/configuracoes/api-tokens");
  await page.getByLabel("Nome").fill(`mcp e2e ${Date.now()}`);
  await page.getByLabel("Papel máximo").selectOption(role);
  await page.getByRole("button", { name: "Criar token" }).click();
  return page.getByLabel("Token gerado").inputValue();
}

let seq = 0;
async function rpc(api: APIRequestContext, method: string, params?: Record<string, unknown>) {
  const res = await api.post("/api/mcp", { data: { jsonrpc: "2.0", id: ++seq, method, ...(params ? { params } : {}) } });
  return { status: res.status(), body: await res.json() };
}

test.describe("servidor MCP (Fase 17)", () => {
  test("token conecta, lista ferramentas pelo papel e chama com a RLS do dono", async ({ page, playwright }) => {
    test.setTimeout(120_000);
    await signIn(page, USERS.adminA);
    await page.goto("/configuracoes/api-tokens");
    await expect(page.getByText("Conectar o Claude e outros agentes (MCP)")).toBeVisible();
    await expect(page.getByText(/claude mcp add --transport http vendzen/)).toBeVisible();
    await expectAccessible(page);

    // Sem token: 401 com WWW-Authenticate. Cookie de sessão não basta.
    const anon = await page.request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "ping" } });
    expect(anon.status()).toBe(401);
    expect(anon.headers()["www-authenticate"]).toContain("Bearer");

    const viewerToken = await createToken(page, "viewer");
    const viewer = await playwright.request.newContext({ baseURL: BASE, extraHTTPHeaders: { Authorization: `Bearer ${viewerToken}` } });

    const init = await rpc(viewer, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
    expect(init.status).toBe(200);
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect(init.body.result.capabilities.tools).toBeTruthy();

    const note = await viewer.post("/api/mcp", { data: { jsonrpc: "2.0", method: "notifications/initialized" } });
    expect(note.status()).toBe(202);

    const list = await rpc(viewer, "tools/list");
    const names: string[] = list.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("buscar_contatos");
    expect(names).not.toContain("enviar_mensagem");
    expect(names).not.toContain("criar_tarefa");

    // Leitor não chama ferramenta de escrita nem sabendo o nome.
    const denied = await rpc(viewer, "tools/call", { name: "criar_tarefa", arguments: { titulo: "x" } });
    expect(denied.body.error.code).toBe(-32602);

    const found = await rpc(viewer, "tools/call", { name: "buscar_contatos", arguments: { busca: "Marina" } });
    expect(found.body.result.isError).toBe(false);
    const contatos = found.body.result.structuredContent.contatos as { nome: string }[];
    expect(contatos.some((c) => c.nome.startsWith("Marina"))).toBe(true);

    // Argumento inválido volta como erro da ferramenta (o modelo lê e corrige).
    const bad = await rpc(viewer, "tools/call", { name: "ver_contato", arguments: { contato_id: "nao-e-uuid" } });
    expect(bad.body.result.isError).toBe(true);

    const funis = await rpc(viewer, "tools/call", { name: "listar_funis", arguments: {} });
    expect(funis.body.result.structuredContent.funis.length).toBeGreaterThan(0);

    const unknown = await rpc(viewer, "resources/list");
    expect(unknown.body.error.code).toBe(-32601);
    await viewer.dispose();

    // Gerente cria uma tarefa: grava como o token (actor api_token).
    const managerToken = await createToken(page, "manager");
    const manager = await playwright.request.newContext({ baseURL: BASE, extraHTTPHeaders: { Authorization: `Bearer ${managerToken}` } });
    const titulo = `Ligar pelo MCP ${Date.now()}`;
    const task = await rpc(manager, "tools/call", { name: "criar_tarefa", arguments: { titulo } });
    expect(task.body.result.isError).toBe(false);
    const tasks = await rpc(manager, "tools/call", { name: "listar_tarefas", arguments: { escopo: "all" } });
    expect(JSON.stringify(tasks.body.result.structuredContent)).toContain(titulo);
    await manager.dispose();
  });
});
