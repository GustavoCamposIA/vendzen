import { apiRoute } from "@/server/api";
import { addLeadNote } from "@/server/services/leads";

/** POST /api/v1/leads/:id/notes — { body }. */
export const POST = apiRoute<{ id: string }>({ permission: "leads.write", idempotent: true }, async ({ ctx, params, body }) => ({
  data: await addLeadNote(ctx, params.id, body),
  status: 201,
}));
