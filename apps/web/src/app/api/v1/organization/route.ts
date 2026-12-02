import { apiRoute } from "@/server/api";
import { getOrganization, updateOrganization } from "@/server/services/organizations";

/** GET /api/v1/organization */
export const GET = apiRoute({ permission: "org.read" }, async ({ ctx }) => ({ data: await getOrganization(ctx) }));

/** PATCH /api/v1/organization — admin. */
export const PATCH = apiRoute({ permission: "org.update" }, async ({ ctx, body }) => ({
  data: await updateOrganization(ctx, body),
}));
