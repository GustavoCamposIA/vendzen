import { apiRoute } from "@/server/api";
import { createContact, listContacts } from "@/server/services/contacts";

/** GET /api/v1/contacts — lista (q, tag, owner=me|none|uuid, blocked, limit, cursor). A carteira vale (ADR 0009). */
export const GET = apiRoute({ permission: "contacts.read" }, async ({ ctx, req }) => {
  const { items, nextCursor } = await listContacts(ctx, Object.fromEntries(req.nextUrl.searchParams));
  return { data: items, meta: { nextCursor } };
});

/** POST /api/v1/contacts — cria um contato (CPF opcional, guardado cifrado). */
export const POST = apiRoute({ permission: "contacts.write", idempotent: true }, async ({ ctx, body }) => ({
  data: await createContact(ctx, body, "api"),
  status: 201,
}));
