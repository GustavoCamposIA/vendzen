import { NextResponse } from "next/server";
import { sql, withService } from "@leadify/db";

/** Healthcheck do app (usado pelo Docker/Caddy). Não expõe detalhes internos. */
export async function GET() {
  const started = Date.now();
  let database = "ok";
  try {
    await withService("health", (trx) => sql`select 1`.execute(trx));
  } catch {
    database = "down";
  }
  const healthy = database === "ok";
  return NextResponse.json(
    { status: healthy ? "ok" : "degraded", database, latency_ms: Date.now() - started },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
