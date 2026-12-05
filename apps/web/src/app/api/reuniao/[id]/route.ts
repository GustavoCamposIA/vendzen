import type { NextRequest } from "next/server";
import { AppError } from "@vendzen/core";
import { clientIp, publicJson, readJson } from "@/server/public-api";
import { cancelManaged, managedSlots, rescheduleManaged } from "@/server/services/public-booking";

/** Link do e-mail (Fase 8a): horários para remarcar (GET ?t=) e remarcar/cancelar (POST). Sem login. */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  return publicJson(req, async () => ({ slots: await managedSlots(id, req.nextUrl.searchParams.get("t"), clientIp(req)) }));
}

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const body = (await readJson(req)) as { t?: string; action?: string; start?: string; reason?: string };
  return publicJson(req, async () => {
    if (body.action === "remarcar") await rescheduleManaged(id, body.t ?? null, body.start, clientIp(req));
    else if (body.action === "cancelar") await cancelManaged(id, body.t ?? null, body.reason, clientIp(req));
    else throw new AppError("bad_request", "Ação inválida.");
    return { done: body.action };
  });
}
