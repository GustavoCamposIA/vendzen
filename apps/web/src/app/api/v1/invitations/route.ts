import { apiRoute } from "@/server/api";
import { createInvitation, listInvitations } from "@/server/services/invitations";
import { getOrganization } from "@/server/services/organizations";

/** GET /api/v1/invitations */
export const GET = apiRoute({ permission: "invitations.read" }, async ({ ctx }) => ({
  data: await listInvitations(ctx),
}));

/** POST /api/v1/invitations — aceita Idempotency-Key. Devolve o link de aceite. */
export const POST = apiRoute({ permission: "invitations.create", idempotent: true }, async ({ ctx, body }) => {
  const org = await getOrganization(ctx);
  const { invitation, link, emailed } = await createInvitation(ctx, body, org.name);
  return { data: { ...invitation, link, emailed }, status: 201 };
});
