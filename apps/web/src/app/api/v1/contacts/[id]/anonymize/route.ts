import { apiRoute } from "@/server/api";
import { anonymizeContact } from "@/server/services/contacts";

/** POST /api/v1/contacts/:id/anonymize — LGPD: apaga os dados pessoais e mantém os leads (gerente+). */
export const POST = apiRoute<{ id: string }>({ permission: "contacts.delete" }, async ({ ctx, params }) => {
  await anonymizeContact(ctx, params.id);
  return { data: { id: params.id, anonymized: true } };
});
