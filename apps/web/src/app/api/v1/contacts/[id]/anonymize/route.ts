import { apiRoute } from "@/server/api";
import { createLgpdRequest } from "@/server/services/lgpd";

/**
 * POST /api/v1/contacts/:id/anonymize — { channel?, description? }. Desde a Fase 5c (ADR 0024) não apaga
 * na hora: registra uma solicitação LGPD de apagamento (202), que um gerente aprova em
 * POST /api/v1/lgpd-requests/:id/approve. O worker então apaga em cascata e grava o recibo.
 */
export const POST = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params, body }) => {
  const b = (body ?? {}) as { channel?: unknown; description?: unknown };
  const request = await createLgpdRequest(ctx, {
    contact_id: params.id,
    kind: "apagar",
    channel: typeof b.channel === "string" ? b.channel : "outro",
    description: typeof b.description === "string" ? b.description : undefined,
  });
  return { data: { id: params.id, lgpd_request: request }, status: 202 };
});
