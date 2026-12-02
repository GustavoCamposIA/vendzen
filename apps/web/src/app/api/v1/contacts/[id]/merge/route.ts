import { z } from "zod";
import { uuidSchema } from "@leadify/core";
import { apiRoute } from "@/server/api";
import { mergeContacts } from "@/server/services/contacts";

const bodySchema = z.object({ merge_id: uuidSchema });

/** POST /api/v1/contacts/:id/merge — { merge_id }: junta aquele contato neste (gerente+). */
export const POST = apiRoute<{ id: string }>({ permission: "contacts.merge" }, async ({ ctx, params, body }) => {
  const { merge_id } = bodySchema.parse(body);
  await mergeContacts(ctx, params.id, merge_id);
  return { data: { id: params.id, mergedId: merge_id } };
});
