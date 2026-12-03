import { apiRoute } from "@/server/api";
import { lgpdExportUrl } from "@/server/services/lgpd";

/** GET /api/v1/lgpd-requests/:id/export — URL assinada (5 min) do ZIP do titular. Cada chamada é auditada. */
export const GET = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params }) => ({
  data: { url: await lgpdExportUrl(ctx, params.id), expires_in: 300 },
}));
