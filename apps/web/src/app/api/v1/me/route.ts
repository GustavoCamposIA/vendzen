import { apiRoute } from "@/server/api";
import { getOrganization } from "@/server/services/organizations";

/** GET /api/v1/me — quem está chamando e em qual organização. */
export const GET = apiRoute({}, async ({ ctx }) => {
  const org = await getOrganization(ctx);
  return {
    data: {
      actor: { kind: ctx.actorKind, id: ctx.actorId, userId: ctx.userId },
      role: ctx.role,
      organization: { id: org.id, name: org.name, slug: org.slug, timezone: org.timezone, currency: org.currency },
    },
  };
});
