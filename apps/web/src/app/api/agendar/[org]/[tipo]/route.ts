import type { NextRequest } from "next/server";
import { clientIp, publicJson, readJson } from "@/server/public-api";
import { createPublicBooking, publicSlots } from "@/server/services/public-booking";

/** Página pública de agendamento (Fase 8a): horários livres (GET) e marcar (POST). Sem login. */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ org: string; tipo: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { org, tipo } = await params;
  return publicJson(req, async () => ({ slots: await publicSlots(org, tipo, clientIp(req)) }));
}

export async function POST(req: NextRequest, { params }: Params) {
  const { org, tipo } = await params;
  const body = await readJson(req);
  return publicJson(req, () => createPublicBooking(org, tipo, body, clientIp(req)), 201);
}
