import { apiRoute } from "@/server/api";
import { deleteCompany, getCompany, updateCompany } from "@/server/services/companies";

/** GET /api/v1/companies/:id — empresa, pessoas vinculadas e leads. */
export const GET = apiRoute<{ id: string }>({ permission: "companies.read" }, async ({ ctx, params }) => {
  const c = await getCompany(ctx, params.id);
  return { data: { ...c.company, people: c.people, leads: c.leads } };
});

/** PATCH /api/v1/companies/:id — atualização parcial. */
export const PATCH = apiRoute<{ id: string }>({ permission: "companies.write" }, async ({ ctx, params, body }) => ({
  data: await updateCompany(ctx, params.id, body),
}));

/** DELETE /api/v1/companies/:id — gerente+. Os contatos e leads ficam. */
export const DELETE = apiRoute<{ id: string }>({ permission: "companies.delete" }, async ({ ctx, params }) => {
  await deleteCompany(ctx, params.id);
  return { data: { id: params.id, deleted: true } };
});
