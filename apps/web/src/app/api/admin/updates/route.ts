import { NextResponse } from "next/server";
import { requirePlatformAdmin } from "@/server/session";
import { getUpdateOverview } from "@/server/services/updates";

/**
 * Andamento da atualização para a tela Admin → Atualizações (ADR 0034). A tela consulta a cada 3 s
 * enquanto há pedido aberto; durante o reinício do app a consulta falha e a tela espera voltar.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await requirePlatformAdmin();
  const o = await getUpdateOverview();
  return NextResponse.json(
    {
      ok: true,
      data: {
        open: o.open ? { id: o.open.id, kind: o.open.kind, status: o.open.status, step: o.open.step } : null,
        vigia_seen_at: o.state.vigia_seen_at,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
