import { defineConfig, devices } from "@playwright/test";

/**
 * E2E das jornadas críticas. Requer Supabase local com o seed (`pnpm db:reset`)
 * e apps/web/.env.local (`pnpm env:local`). Sobe o app e o worker.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          name: "web",
          command: process.env.CI ? "pnpm start" : "pnpm dev",
          url: "http://localhost:3000/api/health",
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
          // `pnpm start` roda com NODE_ENV=production, que recusa o provedor de IA falso do seed.
          // Só o E2E o libera, e de forma explícita (packages/ai/src/fake.ts).
          env: { VENDZEN_ALLOW_FAKE_AI: "1" },
        },
        {
          // Importação e enriquecimento rodam no worker (ADR 0008). Um segundo worker local
          // não atrapalha: a fila usa SKIP LOCKED.
          name: "worker",
          command: "pnpm --filter worker start",
          // WhatsApp do E2E: o worker fala com o WAHA falso do teste (e2e/waha.ts).
          // E2E_WORKER_JOB_TYPES (ex.: "lgpd.export,lgpd.erase") limita o que este worker pega:
          // no banco de dev ele não toca nos jobs reais (mensagens do número pareado, IA).
          env: {
            WAHA_URL: "http://127.0.0.1:3299",
            WAHA_API_KEY: "e2e-waha-key",
            WORKER_JOB_TYPES: process.env.E2E_WORKER_JOB_TYPES ?? "",
            VENDZEN_ALLOW_FAKE_AI: "1",
          },
          wait: { stdout: /worker iniciado/ },
          stdout: "ignore",
          timeout: 60_000,
        },
      ],
});
