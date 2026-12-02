import { apiRoute } from "@/server/api";
import { revokeApiToken } from "@/server/services/api-tokens";

/** DELETE /api/v1/api-tokens/:id — revoga (admin). */
export const DELETE = apiRoute<{ id: string }>({ permission: "api_tokens.manage" }, async ({ ctx, params }) => {
  await revokeApiToken(ctx, params.id);
  return { data: { id: params.id, revoked: true } };
});
