import "server-only";
import {
  AppError,
  createCompanySchema,
  linkCompanyPersonSchema,
  onlyDigits,
  paginationSchema,
  updateCompanySchema,
  uuidSchema,
} from "@vendzen/core";
import { sql } from "@vendzen/db";
import { z } from "zod";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, checkCustomFields, customFieldDefs, decodeCursor, ensureTags, likeTerm, notFound, page, pg } from "./crm-common";

/** Empresas (CNPJ opcional, enriquecido em segundo plano pelo worker). Toda a equipe vê. */

const companyFiltersSchema = paginationSchema.extend({ q: z.string().trim().max(100).optional() });

export async function listCompanies(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "companies.read");
  const f = companyFiltersSchema.parse(input ?? {});
  const offset = decodeCursor(f.cursor);
  const rows = await db(ctx, (trx) => {
    let q = trx
      .selectFrom("companies as co")
      .select(["co.id", "co.name", "co.legal_name", "co.cnpj", "co.email", "co.phone_e164", "co.tags", "co.enriched_at", "co.created_at"])
      .select((eb) =>
        eb
          .selectFrom("company_people as cp")
          .select(sql<number>`count(*)::int`.as("n"))
          .whereRef("cp.company_id", "=", "co.id")
          .as("people"),
      )
      .where("co.organization_id", "=", ctx.orgId);
    if (f.q) {
      const digits = onlyDigits(f.q);
      q = q.where((eb) =>
        eb.or([
          eb(sql`app.search_norm(co.name)`, "like", sql`app.search_norm(${likeTerm(f.q!)})`),
          eb(sql`app.search_norm(coalesce(co.legal_name, ''))`, "like", sql`app.search_norm(${likeTerm(f.q!)})`),
          ...(digits.length >= 4 ? [eb("co.cnpj", "like", likeTerm(digits))] : []),
        ]),
      );
    }
    return q.orderBy("co.name").orderBy("co.id").limit(f.limit + 1).offset(offset).execute();
  });
  return page(rows, f.limit, offset);
}

export async function getCompany(ctx: RequestCtx, companyId: string) {
  assertCan(ctx, "companies.read");
  const id = uuidSchema.parse(companyId);
  const data = await db(ctx, async (trx) => {
    const company = await trx
      .selectFrom("companies")
      .selectAll()
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!company) return null;
    const [people, leads, defs] = await Promise.all([
      // A RLS de contatos filtra quem o usuário não enxerga (carteira).
      trx
        .selectFrom("company_people as cp")
        .innerJoin("contacts as c", "c.id", "cp.contact_id")
        .select(["cp.id as link_id", "c.id", "c.name", "c.phone_e164", "c.email", "cp.role_title", "cp.is_primary"])
        .where("cp.organization_id", "=", ctx.orgId)
        .where("cp.company_id", "=", id)
        .orderBy("cp.is_primary", "desc")
        .orderBy("c.name")
        .execute(),
      trx
        .selectFrom("leads as l")
        .innerJoin("stages as s", "s.id", "l.stage_id")
        .select(["l.id", "l.title", "l.status", "l.value_cents", "l.currency", "s.name as stage_name", "s.color"])
        .where("l.organization_id", "=", ctx.orgId)
        .where("l.company_id", "=", id)
        .orderBy("l.updated_at", "desc")
        .execute(),
      customFieldDefs(trx, ctx.orgId, "company"),
    ]);
    return { company, people, leads, defs };
  });
  if (!data) notFound("Empresa");
  return data;
}

function companyValues(data: z.infer<typeof updateCompanySchema>) {
  return {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.legal_name !== undefined ? { legal_name: data.legal_name } : {}),
    ...(data.cnpj !== undefined ? { cnpj: data.cnpj } : {}),
    ...(data.email !== undefined ? { email: data.email } : {}),
    ...(data.phone !== undefined ? { phone_e164: data.phone } : {}),
    ...(data.website !== undefined ? { website: data.website } : {}),
    ...(data.tags !== undefined ? { tags: data.tags } : {}),
    ...(data.owner_user_id !== undefined ? { owner_user_id: data.owner_user_id } : {}),
  };
}

export async function createCompany(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "companies.write");
  const data = createCompanySchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const defs = await customFieldDefs(trx, ctx.orgId, "company");
      const custom = checkCustomFields(defs, data.custom_fields ?? {});
      await ensureTags(trx, ctx.orgId, data.tags);
      return trx
        .insertInto("companies")
        .values({
          organization_id: ctx.orgId,
          name: data.name,
          ...companyValues(data),
          custom_fields: JSON.stringify(custom),
          created_by: ctx.userId,
        })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();
    }),
  );
}

export async function updateCompany(ctx: RequestCtx, companyId: string, input: unknown) {
  assertCan(ctx, "companies.write");
  const id = uuidSchema.parse(companyId);
  const data = updateCompanySchema.parse(input);
  return pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("companies")
        .select(["custom_fields"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!current) notFound("Empresa");
      const defs = await customFieldDefs(trx, ctx.orgId, "company");
      const custom =
        data.custom_fields !== undefined
          ? checkCustomFields(defs, data.custom_fields, { partial: true, current: current.custom_fields as Record<string, unknown> })
          : undefined;
      await ensureTags(trx, ctx.orgId, data.tags);
      const row = await trx
        .updateTable("companies")
        .set({ ...companyValues(data), ...(custom !== undefined ? { custom_fields: JSON.stringify(custom) } : {}) })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "name"])
        .executeTakeFirst();
      if (!row) throw new AppError("forbidden");
      return row;
    }),
  );
}

export async function deleteCompany(ctx: RequestCtx, companyId: string) {
  assertCan(ctx, "companies.delete");
  const id = uuidSchema.parse(companyId);
  const row = await pg(
    db(ctx, (trx) =>
      trx.deleteFrom("companies").where("organization_id", "=", ctx.orgId).where("id", "=", id).returning("id").executeTakeFirst(),
    ),
  );
  if (!row) notFound("Empresa");
}

/** Pede um novo enriquecimento pelo CNPJ (o worker consulta a Receita). */
export async function refreshCompanyEnrichment(ctx: RequestCtx, companyId: string) {
  assertCan(ctx, "companies.write");
  const id = uuidSchema.parse(companyId);
  const company = await db(ctx, (trx) =>
    trx.selectFrom("companies").select(["id", "cnpj"]).where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst(),
  );
  if (!company) notFound("Empresa");
  if (!company.cnpj) throw new AppError("validation_failed", "Informe o CNPJ antes de buscar os dados.");
  await asOrg(ctx, (trx, org) =>
    sql`select app.enqueue_job(${org}::uuid, 'company.enrich_cnpj', ${JSON.stringify({ company_id: id })}::jsonb,
                               ${`company.enrich_cnpj:${id}`}, now())`.execute(trx),
  );
}

export async function linkCompanyPerson(ctx: RequestCtx, companyId: string, input: unknown) {
  assertCan(ctx, "companies.write");
  const id = uuidSchema.parse(companyId);
  const data = linkCompanyPersonSchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("company_people")
        .values({ organization_id: ctx.orgId, company_id: id, contact_id: data.contact_id, role_title: data.role_title, is_primary: data.is_primary })
        .execute(),
    ),
  );
}

export async function unlinkCompanyPerson(ctx: RequestCtx, linkId: string) {
  assertCan(ctx, "companies.write");
  const id = uuidSchema.parse(linkId);
  await db(ctx, (trx) => trx.deleteFrom("company_people").where("organization_id", "=", ctx.orgId).where("id", "=", id).execute());
}

export async function searchCompanyOptions(ctx: RequestCtx, q: string) {
  const { items } = await listCompanies(ctx, { q, limit: 10 });
  return items.map((c) => ({ id: c.id, name: c.name }));
}
