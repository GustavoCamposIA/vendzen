import { apiRoute } from "@/server/api";
import { listFollowupFlows } from "@/server/services/followups";

/** GET /api/v1/followups — fluxos de follow-up com quantos estão em andamento e a taxa de resposta (30 dias). */
export const GET = apiRoute({ permission: "followups.manage" }, async ({ ctx }) => ({
  data: await listFollowupFlows(ctx),
}));
