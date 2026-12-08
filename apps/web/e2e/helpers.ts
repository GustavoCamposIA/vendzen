import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Usuários do supabase/seed.sql (senha de desenvolvimento). */
export const PASSWORD = "Vendzen-dev-123";
export const USERS = {
  adminA: "admin@sorriso.test",
  managerA: "gerente@sorriso.test",
  agentA: "atendente@sorriso.test",
  viewerA: "leitor@sorriso.test",
  adminB: "admin@horizonte.test",
  managerB: "gerente@horizonte.test",
  viewerB: "leitor@horizonte.test",
  platform: "plataforma@vendzen.test",
} as const;

export const ORG_A = "00000000-0000-4000-b000-00000000000a";
export const ORG_B = "00000000-0000-4000-b000-00000000000b";

export async function signIn(page: Page, email: string) {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.waitForURL(/\/(inicio|criar-organizacao)/);
}

/**
 * Espera a conexão de tempo real estar inscrita (o "ready" do servidor). O 200 de /api/realtime
 * sai antes da inscrição: um sinal criado nesse intervalo se perde.
 */
export async function waitForRealtime(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.realtime === "on", null, { timeout: 15_000 });
}

/** Falha se a página tiver violações de acessibilidade sérias ou críticas. */
export async function expectAccessible(page: Page) {
  // Com "reduzir movimento" o aviso (toast) não anima: ou não está na tela, ou está inteiro. Sem isso
  // um aviso que chega no meio da medição sai meio transparente e o axe mede um contraste que ninguém vê.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Aviso (toast) entrando, saindo ou indo para trás da pilha fica meio transparente (o cartão e o
  // conteúdo dele animam a opacidade em separado) e o axe mede um contraste que ninguém vê:
  // espera o cartão e cada filho ficarem parados (opacidade 0 ou 1) antes de medir.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("[data-sonner-toast], [data-sonner-toast] > *")].every((t) =>
        ["0", "1"].includes(getComputedStyle(t).opacity),
      ),
    null,
    { timeout: 5_000 },
  );
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  // Mostra os elementos que falharam para o erro ser acionável.
  const describe = (v: (typeof serious)[number]) =>
    `${v.id}: ${v.help} → ${v.nodes
      .map((n) => `${n.target.join(" ")} (${n.failureSummary?.split("\n").at(-1)?.trim() ?? ""})`)
      .join(" | ")}`;
  expect(serious.map(describe)).toEqual([]);
}
