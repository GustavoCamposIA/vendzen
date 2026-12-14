"use server";

import { requireOrg } from "@/server/session";
import { reportShareUrl } from "@/server/services/results";

/** Link de leitura do relatório do mês (30 dias), para mandar ao cliente ou imprimir. */
export async function shareReportAction(period: string): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; error: string }> {
  try {
    const { ctx } = await requireOrg("reports.view");
    const r = reportShareUrl(ctx, period);
    return { ok: true, url: r.url, expiresAt: r.expiresAt.toISOString() };
  } catch {
    return { ok: false, error: "Não foi possível gerar o link." };
  }
}
