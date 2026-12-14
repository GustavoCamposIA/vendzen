import { NextResponse, type NextRequest } from "next/server";
import { publicProposalPdf } from "@/server/services/proposals";

/** PDF da proposta pelo link do cliente (sem login, vale pelo HMAC). */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pdf = await publicProposalPdf(id, req.nextUrl.searchParams.get("t"));
  if (!pdf) return new NextResponse(null, { status: 404 });
  return new NextResponse(pdf.bytes as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${pdf.filename}"`, "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" },
  });
}
