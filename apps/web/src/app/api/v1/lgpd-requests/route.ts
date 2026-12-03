import { apiRoute } from "@/server/api";
import { createLgpdRequest, listLgpdRequests } from "@/server/services/lgpd";

/** GET /api/v1/lgpd-requests — status=abertas (padrão) | todas, contact_id, limit (até 500). Gerente+. */
export const GET = apiRoute({ permission: "lgpd.manage" }, async ({ ctx, req }) => {
  const sp = req.nextUrl.searchParams;
  return {
    data: await listLgpdRequests(ctx, {
      status: sp.get("status") === "todas" ? "todas" : "abertas",
      contact_id: sp.get("contact_id") ?? undefined,
      limit: Number(sp.get("limit")) || undefined,
    }),
  };
});

/**
 * POST /api/v1/lgpd-requests — { contact_id, kind: exportar|apagar|corrigir, channel, description }.
 * Registra o pedido do titular (prazo de 15 dias); nada é executado antes da aprovação.
 */
export const POST = apiRoute({ permission: "lgpd.manage", idempotent: true }, async ({ ctx, body }) => ({
  data: await createLgpdRequest(ctx, body),
  status: 201,
}));
