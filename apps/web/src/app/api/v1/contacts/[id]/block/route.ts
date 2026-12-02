import { apiRoute } from "@/server/api";
import { setContactBlocked } from "@/server/services/contacts";

/** POST /api/v1/contacts/:id/block — { blocked: boolean, reason? }. */
export const POST = apiRoute<{ id: string }>({ permission: "contacts.write" }, async ({ ctx, params, body }) => ({
  data: await setContactBlocked(ctx, params.id, body),
}));
