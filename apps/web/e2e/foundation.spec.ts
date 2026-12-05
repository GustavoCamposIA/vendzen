import { expect, test } from "@playwright/test";
import { expectAccessible, ORG_B, signIn, USERS } from "./helpers";

test.describe("autenticação", () => {
  test("login é acessível e leva ao início", async ({ page }) => {
    await page.goto("/entrar");
    await expectAccessible(page);
    await signIn(page, USERS.adminA);
    await expect(page.getByRole("heading", { name: /Olá/ })).toBeVisible();
    await expect(page.getByText("Primeiros passos", { exact: true })).toBeVisible();
    await expectAccessible(page);
  });

  test("senha errada mostra erro sem revelar detalhes", async ({ page }) => {
    await page.goto("/entrar");
    await page.getByLabel("E-mail").fill(USERS.adminA);
    await page.getByLabel("Senha").fill("errada-123");
    await page.getByRole("button", { name: "Entrar" }).click();
    // filter: o Next.js mantém um role="alert" vazio (anunciador de rotas) na página.
    await expect(page.getByRole("alert").filter({ hasText: "E-mail ou senha incorretos" })).toBeVisible();
  });

  test("telas do app exigem login", async ({ page }) => {
    await page.goto("/configuracoes/equipe");
    await expect(page).toHaveURL(/\/entrar\?next=%2Fconfiguracoes%2Fequipe/);
  });
});

test.describe("RBAC na interface", () => {
  test("atendente não vê API tokens nem auditoria e recebe 403 por URL", async ({ page }) => {
    await signIn(page, USERS.agentA);
    const nav = page.getByRole("navigation", { name: "Principal" });
    await expect(nav.getByRole("link", { name: "Equipe" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "API tokens" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Auditoria" })).toHaveCount(0);

    await page.goto("/configuracoes/api-tokens");
    await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
  });

  test("não-admin da plataforma não entra em /admin", async ({ page }) => {
    await signIn(page, USERS.adminA);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Acesso negado" })).toBeVisible();
  });
});

test.describe("barra lateral", () => {
  test("grupos abrem e fecham, a escolha fica e o grupo da tela atual abre sozinho", async ({ page }) => {
    await signIn(page, USERS.adminB);
    const nav = page.getByRole("navigation", { name: "Principal" });
    const crm = nav.getByRole("button", { name: "CRM" });
    const contatos = nav.getByRole("link", { name: "Contatos" });

    await expect(crm).toHaveAttribute("aria-expanded", "true");
    await expect(contatos).toBeVisible();
    await crm.click();
    await expect(crm).toHaveAttribute("aria-expanded", "false");
    await expect(contatos).toBeHidden();
    await expectAccessible(page);

    // Recarregou: continua fechado (cookie lido no servidor).
    await page.reload();
    await expect(nav.getByRole("button", { name: "CRM" })).toHaveAttribute("aria-expanded", "false");
    await expect(contatos).toBeHidden();

    // Entrou numa tela do grupo por fora da barra: o grupo abre para mostrar onde está.
    await page.goto("/crm/contatos");
    await expect(nav.getByRole("button", { name: "CRM" })).toHaveAttribute("aria-expanded", "true");
    await expect(contatos).toHaveAttribute("aria-current", "page");
  });
});

test.describe("equipe e convites", () => {
  test("gerente convida e o link de convite aparece", async ({ page }) => {
    await signIn(page, USERS.managerA);
    await page.goto("/configuracoes/equipe");
    await expect(page.getByRole("heading", { name: "Equipe" })).toBeVisible();
    await expectAccessible(page);
    const email = `e2e-${Date.now()}@sorriso.test`;
    await page.getByLabel("E-mail").fill(email);
    await page.getByRole("button", { name: "Convidar" }).click();
    await expect(page.getByLabel(/Link do convite/)).toHaveValue(/\/convite\//);
    await expect(page.getByRole("cell", { name: email })).toBeVisible();
  });
});

test.describe("isolamento entre tenants pela API", () => {
  test("sessão do tenant A não acessa o tenant B nem por cabeçalho", async ({ page }) => {
    await signIn(page, USERS.adminA);
    const res = await page.request.get("/api/v1/members", { headers: { "X-Organization-Id": ORG_B } });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(res.headers()["x-request-id"]).toBeTruthy();
  });

  test("API token: criado na tela, autentica no /api/v1 e respeita o teto de papel", async ({ page, playwright }) => {
    await signIn(page, USERS.adminA);
    await page.goto("/configuracoes/api-tokens");
    await page.getByLabel("Nome").fill(`e2e ${Date.now()}`);
    await page.getByLabel("Papel máximo").selectOption("agent");
    await page.getByRole("button", { name: "Criar token" }).click();
    const token = await page.getByLabel("Token gerado").inputValue();
    expect(token).toMatch(/^tok_/);

    const api = await playwright.request.newContext({
      baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
      extraHTTPHeaders: { Authorization: `Bearer ${token}` },
    });
    const me = await api.get("/api/v1/me");
    expect(me.status()).toBe(200);
    const meBody = await me.json();
    expect(meBody.data.role).toBe("agent");
    expect(meBody.data.actor.kind).toBe("api_token");

    // Teto "agent": não altera a organização, mesmo o dono sendo admin.
    const patch = await api.patch("/api/v1/organization", { data: { name: "Hack" } });
    expect(patch.status()).toBe(403);

    // Tentar mirar outro tenant pelo cabeçalho não muda nada: a org vem do token.
    const other = await api.get("/api/v1/organization", { headers: { "X-Organization-Id": ORG_B } });
    expect((await other.json()).data.id).not.toBe(ORG_B);
    await api.dispose();
  });

  test("Idempotency-Key devolve a mesma resposta e recusa corpo diferente", async ({ page }) => {
    await signIn(page, USERS.adminA);
    const key = `e2e-${Date.now()}`;
    const email = `idem-${Date.now()}@sorriso.test`;
    const first = await page.request.post("/api/v1/invitations", { data: { email, role: "viewer" }, headers: { "Idempotency-Key": key } });
    expect(first.status()).toBe(201);
    const again = await page.request.post("/api/v1/invitations", { data: { email, role: "viewer" }, headers: { "Idempotency-Key": key } });
    expect(again.status()).toBe(201);
    expect(again.headers()["idempotent-replayed"]).toBe("true");
    expect((await again.json()).data.id).toBe((await first.json()).data.id);
    const conflict = await page.request.post("/api/v1/invitations", {
      data: { email: `x-${email}`, role: "viewer" },
      headers: { "Idempotency-Key": key },
    });
    expect(conflict.status()).toBe(409);
  });
});

test.describe("páginas de erro", () => {
  test("404 tem texto útil e é acessível", async ({ page }) => {
    await page.goto("/nao-existe-esta-pagina");
    await signIn(page, USERS.viewerA);
    await page.goto("/nao-existe-esta-pagina");
    await expect(page.getByRole("heading", { name: "Página não encontrada" })).toBeVisible();
    await expectAccessible(page);
  });
});
