import { NextResponse } from "next/server";
import { isAppError } from "@vendzen/core";
import { requireOrg } from "@/server/session";
import { proposalPdf } from "@/server/services/proposals";

/** PDF da proposta para a equipe (a RLS confere que a pessoa vê o contato). */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("leads.read");
  const { id } = await params;
  try {
    const { bytes, filename } = await proposalPdf(ctx, id);
    return new NextResponse(bytes as BodyInit, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return new NextResponse(null, { status: isAppError(e) && e.code === "not_found" ? 404 : 500 });
  }
}
