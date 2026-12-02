import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Testes de integração com o Supabase local (pnpm db:start).
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      DATA_ENCRYPTION_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      LOG_LEVEL: "silent",
    },
  },
});
