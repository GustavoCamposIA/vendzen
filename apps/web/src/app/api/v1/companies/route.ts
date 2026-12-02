import { apiRoute } from "@/server/api";
import { createCompany, listCompanies } from "@/server/services/companies";

/** GET /api/v1/companies — lista (q, tag, limit, cursor). */
export const GET = apiRoute({ permission: "companies.read" }, async ({ ctx, req }) => {
  const { items, nextCursor } = await listCompanies(ctx, Object.fromEntries(req.nextUrl.searchParams));
  return { data: items, meta: { nextCursor } };
});

/** POST /api/v1/companies — cria; com CNPJ, o enriquecimento (Receita) entra na fila. */
export const POST = apiRoute({ permission: "companies.write", idempotent: true }, async ({ ctx, body }) => ({
  data: await createCompany(ctx, body),
  status: 201,
}));
