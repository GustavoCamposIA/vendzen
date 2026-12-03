#!/usr/bin/env node
/**
 * Gera apps/web/.env.local a partir do Supabase local em execução (`pnpm db:start`).
 * Se o arquivo já existe, só acrescenta as variáveis novas do .env.example (nunca troca
 * as existentes: trocar DATA_ENCRYPTION_KEY deixaria ilegíveis os CPFs já cifrados).
 * --force regenera tudo.
 */
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve("apps/web/.env.local");
const example = readFileSync(resolve("apps/web/.env.example"), "utf8");
const keysOf = (text) => [...text.matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1]);
const exampleValue = (key) => example.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1] ?? "";
const generated = {
  APP_SECRET: () => randomBytes(48).toString("base64url"),
  DATA_ENCRYPTION_KEY: () => randomBytes(32).toString("base64"),
  WAHA_API_KEY: () => randomBytes(32).toString("hex"),
};

if (existsSync(target) && !process.argv.includes("--force")) {
  const have = new Set(keysOf(readFileSync(target, "utf8")));
  const missing = keysOf(example).filter((k) => !have.has(k));
  if (!missing.length) {
    console.log(`${target} já existe e está completo. Use --force para regenerar.`);
    process.exit(0);
  }
  const lines = missing.map((k) => `${k}=${generated[k]?.() ?? exampleValue(k)}`);
  appendFileSync(target, ["", ...lines, ""].join("\n"));
  console.log(`Acrescentado em ${target}: ${missing.join(", ")}`);
  process.exit(0);
}

let status;
try {
  status = JSON.parse(execSync("npx supabase status -o json", { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
} catch {
  console.error("Supabase local não está rodando. Rode `pnpm db:start` antes.");
  process.exit(1);
}

const pick = (...keys) => keys.map((k) => status[k]).find(Boolean) ?? "";
const values = {
  APP_SECRET: generated.APP_SECRET(),
  DATA_ENCRYPTION_KEY: generated.DATA_ENCRYPTION_KEY(),
  WAHA_API_KEY: generated.WAHA_API_KEY(),
  NEXT_PUBLIC_SUPABASE_URL: pick("API_URL") || "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: pick("PUBLISHABLE_KEY", "ANON_KEY"),
  SUPABASE_SECRET_KEY: pick("SECRET_KEY", "SERVICE_ROLE_KEY"),
  DATABASE_URL: pick("DB_URL") || "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
};

const out = example
  .split("\n")
  .map((line) => {
    const m = line.match(/^([A-Z_]+)=/);
    return m && values[m[1]] !== undefined ? `${m[1]}=${values[m[1]]}` : line;
  })
  .join("\n");

writeFileSync(target, out);
console.log(`Gerado ${target}`);
