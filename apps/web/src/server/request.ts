import "server-only";
import { headers } from "next/headers";

/** X-Request-Id gerado pelo proxy.ts (ou um novo, se a rota não passou pelo proxy). */
export async function getRequestId(): Promise<string> {
  const h = await headers();
  return h.get("x-request-id") ?? `req_${crypto.randomUUID()}`;
}

export async function getClientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
}
