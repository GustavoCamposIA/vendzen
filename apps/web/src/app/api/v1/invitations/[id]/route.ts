import { apiRoute } from "@/server/api";
import { revokeInvitation } from "@/server/services/invitations";

/** DELETE /api/v1/invitations/:id — revoga um convite pendente. */
export const DELETE = apiRoute<{ id: string }>({ permission: "invitations.revoke" }, async ({ ctx, params }) => {
  await revokeInvitation(ctx, params.id);
  return { data: { id: params.id, revoked: true } };
});
