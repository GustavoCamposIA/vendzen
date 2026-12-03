import { apiRoute } from "@/server/api";
import { addNote, listNotes } from "@/server/services/conversations";

/** GET /api/v1/conversations/:id/notes — notas internas da conversa (nunca vão ao cliente). */
export const GET = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params }) => ({
  data: await listNotes(ctx, params.id),
}));

/** POST /api/v1/conversations/:id/notes — { body }. Honra Idempotency-Key. */
export const POST = apiRoute<{ id: string }>({ permission: "inbox.note", idempotent: true }, async ({ ctx, params, body }) => ({
  data: await addNote(ctx, params.id, body),
  status: 201,
}));
