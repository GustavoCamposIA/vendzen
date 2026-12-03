import { apiRoute } from "@/server/api";
import { getAgent, publishVersion } from "@/server/services/ai";

/** POST /api/v1/ai/agents/:id/versions/:versionId/publish — coloca a versão no ar (também serve para voltar a uma anterior). */
export const POST = apiRoute<{ id: string; versionId: string }>({ permission: "ai.manage" }, async ({ ctx, params }) => {
  await publishVersion(ctx, params.id, params.versionId);
  return { data: await getAgent(ctx, params.id) };
});
