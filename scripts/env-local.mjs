#!/usr/bin/env node
/**
 * Gera apps/web/.env.local a partir do Supabase local em execução (`pnpm db:start`).
 * Não sobrescreve um arquivo existente sem --force.
 */
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve("apps/web/.env.local");
if (existsSync(target) && !process.argv.includes("--force")) {
  console.log(`${target} já existe. Use --force para regenerar.`);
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
const example = readFileSync(resolve("apps/web/.env.example"), "utf8");
const values = {
  APP_SECRET: randomBytes(48).toString("base64url"),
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
