import { z } from "zod";
import { apiRoute } from "@/server/api";
import { sendTestCapture } from "@/server/services/capture";

const bodySchema = z.object({ payload: z.record(z.string(), z.unknown()).optional() }).optional();

/** POST /api/v1/webhook-sources/:id/test — { payload? } processa um lead de teste pelo mesmo caminho (marcado como teste). */
export const POST = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params, body }) => {
  const input = bodySchema.parse(body ?? undefined);
  const r = await sendTestCapture(ctx, params.id, input?.payload);
  return { data: { capture_id: r.id }, status: 202 };
});
