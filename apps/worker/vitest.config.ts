import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

/** Storage do Supabase local para os testes de mídia (gerado pelo `pnpm env:local`). */
function supabaseEnv(): Record<string, string> {
  const file = resolve(import.meta.dirname, "../web/.env.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const m of readFileSync(file, "utf8").matchAll(/^(NEXT_PUBLIC_SUPABASE_URL|SUPABASE_SECRET_KEY)=(.+)$/gm)) {
    out[m[1]!] = m[2]!.trim();
  }
  return out;
}

export default defineConfig({
  test: {
    // Testes de integração com o Supabase local (pnpm db:start).
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      DATA_ENCRYPTION_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      LOG_LEVEL: "silent",
      ...supabaseEnv(),
    },
  },
});
