import { apiRoute } from "@/server/api";
import { removeMember, updateMember } from "@/server/services/members";

/** PATCH /api/v1/members/:id — muda papel ou status (admin). */
export const PATCH = apiRoute<{ id: string }>({ permission: "members.update" }, async ({ ctx, params, body }) => ({
  data: await updateMember(ctx, params.id, body),
}));

/** DELETE /api/v1/members/:id — admin remove; o próprio membro pode sair. */
export const DELETE = apiRoute<{ id: string }>({}, async ({ ctx, params }) => ({
  data: await removeMember(ctx, params.id),
}));
