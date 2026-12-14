import { NextResponse, type NextRequest } from "next/server";
import { performanceCsv } from "@vendzen/core";
import { requireOrg } from "@/server/session";
import { teamPerformance } from "@/server/services/performance";

/** CSV do desempenho do mês (gerente). Só números por pessoa. */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { ctx } = await requireOrg("reports.view");
  const data = await teamPerformance(ctx, req.nextUrl.searchParams.get("mes") ?? undefined);
  const csv = performanceCsv([...data.people.map((p) => ({ name: p.name, stats: p.stats })), { name: "Equipe (total)", stats: data.team.stats }]);
  return new NextResponse(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="desempenho-${data.period}.csv"`, "Cache-Control": "private, no-store" },
  });
}
