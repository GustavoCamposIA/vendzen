import "server-only";
import { AppError, customFieldDefInputSchema, fieldKeyFromLabel, tagInputSchema, uuidSchema } from "@leadify/core";
import { sql } from "@leadify/db";
import { z } from "zod";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg } from "./crm-common";

/** Configurações do CRM (manager+): etiquetas, campos personalizados e visibilidade da carteira. */

export async function listTags(ctx: RequestCtx) {
  assertCan(ctx, "crm_settings.manage");
  return db(ctx, (trx) =>
    trx
      .selectFrom("tags as t")
      .select(["t.id", "t.name", "t.color"])
      .select((eb) =>
        eb
          .selectFrom("contacts as c")
          .select(sql<number>`count(*)::int`.as("n"))
          .where("c.organization_id", "=", ctx.orgId)
          .where(sql<boolean>`t.name = any(c.tags)`)
          .as("contacts"),
      )
      .where("t.organization_id", "=", ctx.orgId)
      .orderBy("t.name")
      .execute(),
  );
}

export async function createTag(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "crm_settings.manage");
  const data = tagInputSchema.parse(input);
  await pg(db(ctx, (trx) => trx.insertInto("tags").values({ organization_id: ctx.orgId, ...data }).execute()));
}

export async function updateTag(ctx: RequestCtx, tagId: string, input: unknown) {
  assertCan(ctx, "crm_settings.manage");
  const id = uuidSchema.parse(tagId);
  const data = tagInputSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      const tag = await trx.selectFrom("tags").select("name").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst();
      if (!tag) notFound("Etiqueta");
      await trx.updateTable("tags").set(data).where("organization_id", "=", ctx.orgId).where("id", "=", id).execute();
      if (tag.name !== data.name) {
        // Renomeia também onde a etiqueta já foi usada.
        for (const table of ["contacts", "leads", "companies"] as const) {
          await trx
            .updateTable(table)
            .set({ tags: sql<string[]>`array_replace(tags, ${tag.name}, ${data.name})` })
            .where("organization_id", "=", ctx.orgId)
            .where(sql<boolean>`${tag.name} = any(tags)`)
            .execute();
        }
      }
    }),
  );
}

export async function deleteTag(ctx: RequestCtx, tagId: string) {
  assertCan(ctx, "crm_settings.manage");
  const id = uuidSchema.parse(tagId);
  await pg(
    db(ctx, async (trx) => {
      const tag = await trx
        .deleteFrom("tags")
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning("name")
        .executeTakeFirst();
      if (!tag) notFound("Etiqueta");
      for (const table of ["contacts", "leads", "companies"] as const) {
        await trx
          .updateTable(table)
          .set({ tags: sql<string[]>`array_remove(tags, ${tag.name})` })
          .where("organization_id", "=", ctx.orgId)
          .where(sql<boolean>`${tag.name} = any(tags)`)
          .execute();
      }
    }),
  );
}

export async function listAllCustomFieldDefs(ctx: RequestCtx) {
  assertCan(ctx, "crm_settings.manage");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("custom_field_defs")
      .select(["id", "entity", "key", "label", "type", "options", "required", "archived_at", "position"])
      .where("organization_id", "=", ctx.orgId)
      .orderBy("entity")
      .orderBy("position")
      .orderBy("created_at")
      .execute(),
  );
  return rows.map((r) => ({ ...r, options: (r.options as string[]) ?? [] }));
}

export async function createCustomFieldDef(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "crm_settings.manage");
  const data = customFieldDefInputSchema.parse(input);
  const key = data.key ?? fieldKeyFromLabel(data.label);
  await pg(
    db(ctx, async (trx) => {
      const pos = await trx
        .selectFrom("custom_field_defs")
        .select(sql<number>`coalesce(max(position), 0) + 1`.as("n"))
        .where("organization_id", "=", ctx.orgId)
        .where("entity", "=", data.entity)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("custom_field_defs")
        .values({
          organization_id: ctx.orgId,
          entity: data.entity,
          key,
          label: data.label,
          type: data.type,
          options: JSON.stringify(data.options),
          required: data.required,
          position: pos.n,
        })
        .execute();
    }),
  );
}

const updateDefSchema = z.object({
  label: z.string().trim().min(1, "Informe o rótulo.").max(60),
  options: z
    .preprocess((v) => (typeof v === "string" ? v.split(/\r?\n|,/) : v), z.array(z.string().trim().max(60)).max(100))
    .transform((l) => [...new Set(l.filter(Boolean))])
    .optional(),
  required: z.boolean().default(false),
});

/** Chave e tipo não mudam (os valores já gravados dependem deles). */
export async function updateCustomFieldDef(ctx: RequestCtx, defId: string, input: unknown) {
  assertCan(ctx, "crm_settings.manage");
  const id = uuidSchema.parse(defId);
  const data = updateDefSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      const def = await trx
        .selectFrom("custom_field_defs")
        .select(["type"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!def) notFound("Campo");
      const hasOptions = def.type === "select" || def.type === "multiselect";
      if (hasOptions && data.options && data.options.length === 0) {
        throw new AppError("validation_failed", "Informe as opções (uma por linha).");
      }
      await trx
        .updateTable("custom_field_defs")
        .set({
          label: data.label,
          required: data.required,
          ...(hasOptions && data.options ? { options: JSON.stringify(data.options) } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .execute();
    }),
  );
}

export async function setCustomFieldDefArchived(ctx: RequestCtx, defId: string, archived: boolean) {
  assertCan(ctx, "crm_settings.manage");
  const id = uuidSchema.parse(defId);
  await db(ctx, (trx) =>
    trx
      .updateTable("custom_field_defs")
      .set({ archived_at: archived ? new Date() : null })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .execute(),
  );
}

/** ADR 0009: agentes enxergam toda a carteira? (padrão: só a própria + sem dono). */
export async function getCrmVisibility(ctx: RequestCtx) {
  const row = await db(ctx, (trx) =>
    trx.selectFrom("organizations").select("agents_see_all").where("id", "=", ctx.orgId).executeTakeFirstOrThrow(),
  );
  return row.agents_see_all;
}

export async function setCrmVisibility(ctx: RequestCtx, agentsSeeAll: boolean) {
  assertCan(ctx, "org.update");
  const row = await db(ctx, (trx) =>
    trx
      .updateTable("organizations")
      .set({ agents_see_all: agentsSeeAll })
      .where("id", "=", ctx.orgId)
      .returning("id")
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("forbidden");
}
