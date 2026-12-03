import { apiRoute } from "@/server/api";
import { getRun } from "@/server/services/ai";

/** GET /api/v1/ai/runs/:id — execução com os passos (90 dias), as chamadas ao modelo e os guardrails. */
export const GET = apiRoute<{ id: string }>({ permission: "ai.runs.view" }, async ({ ctx, params }) => ({
  data: await getRun(ctx, params.id),
}));
