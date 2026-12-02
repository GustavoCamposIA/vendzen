import { apiRoute } from "@/server/api";
import { attachmentUrl } from "@/server/services/leads";

/** GET /api/v1/attachments/:id — link assinado de download, válido por 5 minutos. */
export const GET = apiRoute<{ id: string }>({ permission: "leads.read" }, async ({ ctx, params }) => ({
  data: { url: await attachmentUrl(ctx, params.id), expiresIn: 300 },
}));
