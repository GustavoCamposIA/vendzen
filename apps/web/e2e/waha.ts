import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { signWahaBody, wahaSessionName } from "@vendzen/channels";
import { deriveSecretKeys, encryptPii } from "@vendzen/core/pii";
import { sql } from "@vendzen/db";
import { getTestDb } from "@vendzen/db/testing";
import type { APIRequestContext } from "@playwright/test";

/**
 * WhatsApp no E2E: o CI não tem WhatsApp. O teste assina webhooks como o WAHA faria
 * (com um segredo conhecido gravado na conexão do seed) e responde no lugar do WAHA
 * com um servidor HTTP falso — o worker do Playwright aponta para ele (playwright.config).
 */

export const SEED_CHANNEL_A = "00000000-0000-4000-f000-0000000000a1";
export const FAKE_WAHA_PORT = 3299;
export const FAKE_WAHA_KEY = "e2e-waha-key";

export function envLocal(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  // O Playwright roda a partir de apps/web.
  const file = resolve(process.cwd(), ".env.local");
  if (!existsSync(file)) return undefined;
  return readFileSync(file, "utf8").match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();
}

/** Grava um segredo conhecido (cifrado com a chave do app) e deixa a conexão "conectada". */
export async function prepareChannel(channelId = SEED_CHANNEL_A, secret = "e2e-webhook-secret") {
  const keys = deriveSecretKeys(envLocal("DATA_ENCRYPTION_KEY"));
  await getTestDb()
    .updateTable("channel_sessions")
    .set({ webhook_secret_enc: encryptPii(keys, secret), status: "working", status_detail: null })
    .where("id", "=", channelId)
    .execute();
  return { channelId, secret, session: wahaSessionName(channelId) };
}

export async function resetChannel(channelId = SEED_CHANNEL_A) {
  await getTestDb().updateTable("channel_sessions").set({ status: "stopped" }).where("id", "=", channelId).execute();
}

/** POST no webhook com o corpo assinado (HMAC-SHA512 do corpo cru). */
export async function postWebhook(
  request: APIRequestContext,
  ch: { channelId: string; secret: string; session: string },
  event: string,
  payload: Record<string, unknown>,
) {
  const body = JSON.stringify({ id: `evt_${Date.now()}_${Math.random().toString(36).slice(2)}`, timestamp: Date.now(), event, session: ch.session, payload, engine: "GOWS" });
  return request.post(`/api/webhooks/waha/${ch.channelId}`, {
    data: body,
    headers: {
      "content-type": "application/json",
      "x-webhook-hmac": signWahaBody(ch.secret, body),
      "x-webhook-hmac-algorithm": "sha512",
    },
  });
}

export type FakeCall = { method: string; path: string; body: Record<string, unknown> | null };

/** WAHA falso: grava as chamadas e responde envio com um id. */
export async function startFakeWaha(): Promise<{ calls: FakeCall[]; close: () => Promise<void> }> {
  const calls: FakeCall[] = [];
  let n = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.headers["x-api-key"] !== FAKE_WAHA_KEY) {
        res.writeHead(401).end();
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8");
      const call: FakeCall = { method: req.method ?? "GET", path: req.url ?? "", body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
      calls.push(call);
      res.setHeader("content-type", "application/json");
      if (call.path.startsWith("/api/send")) {
        res.end(JSON.stringify({ id: `true_${String(call.body?.chatId ?? "")}_E2E${++n}` }));
      } else if (call.path.startsWith("/api/contacts/check-exists")) {
        // Primeira mensagem para um número (ex.: automação para lead captado): todo número "tem WhatsApp".
        const phone = new URL(call.path, "http://fake").searchParams.get("phone") ?? "";
        res.end(JSON.stringify({ numberExists: true, chatId: `${phone}@c.us` }));
      } else {
        res.end("{}");
      }
    });
  });
  await new Promise<void>((r) => server.listen(FAKE_WAHA_PORT, "127.0.0.1", r));
  return { calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Outro worker (ex.: o do `pnpm dev`) disputaria o envio e chamaria o WAHA de verdade. */
export async function workersListening(): Promise<number> {
  const r = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity where query ilike 'listen vendzen_jobs%'`.execute(getTestDb());
  return r.rows[0]!.n;
}
