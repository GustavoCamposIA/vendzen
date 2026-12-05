import { apiRoute } from "@/server/api";
import { stopFollowup } from "@/server/services/followups";

/** DELETE /api/v1/followup-enrollments/:id — para o follow-up (fica no histórico como "parado"). */
export const DELETE = apiRoute<{ id: string }>({ permission: "followups.enroll" }, async ({ ctx, params }) => {
  await stopFollowup(ctx, params.id);
  return { data: { id: params.id, status: "parado" } };
});
