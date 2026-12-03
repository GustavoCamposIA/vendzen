import { NextResponse, type NextRequest } from "next/server";
import { isAppError } from "@vendzen/core";
import { requireOrg } from "@/server/session";
import { messageMediaUrl } from "@/server/services/conversations";

/**
 * Mídia de uma mensagem: confere pela RLS que a pessoa vê a mensagem e redireciona para
 * uma URL assinada de 5 min do Storage. `?download=1` baixa com o nome original.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ messageId: string }> }) {
  const { ctx } = await requireOrg("inbox.read");
  const { messageId } = await params;
  try {
    const url = await messageMediaUrl(ctx, messageId, { download: req.nextUrl.searchParams.get("download") === "1" });
    return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "private, max-age=240" } });
  } catch (e) {
    const status = isAppError(e) && e.code === "not_found" ? 404 : 503;
    return new NextResponse(null, { status });
  }
}
