import "server-only";
import {
  AppError,
  availabilitySchema,
  capacitySchema,
  sectorMemberSchema,
  sectorSchema,
  uuidSchema,
} from "@vendzen/core";
import { sql } from "@vendzen/db";
import { assertCan, db, type RequestCtx } from "../context";
import { notFound, pg } from "./crm-common";

/**
 * Setores, membros e disponibilidade (Fase 3b). Todos os membros veem os setores (para
 * transferir e filtrar); só gerente administra. A visibilidade das conversas por setor é
 * da RLS (ADR 0013); o rodízio roda no worker (conversation.distribute).
 */

export async function listSectors(ctx: RequestCtx, opts: { includeArchived?: boolean } = {}) {
  assertCan(ctx, "inbox.read");
  return db(ctx, async (trx) => {
    let q = trx
      .selectFrom("sectors")
      .select(["id", "name", "round_robin", "archived_at", "created_at"])
      .where("organization_id", "=", ctx.orgId);
    if (!opts.includeArchived) q = q.where("archived_at", "is", null);
    const sectors = await q.orderBy("name").execute();
    const members = await trx
      .selectFrom("sector_members as sm")
      .leftJoin("profiles as p", "p.id", "sm.user_id")
      .select(["sm.sector_id", "sm.user_id", "sm.is_supervisor", "p.full_name", "p.email"])
      .where("sm.organization_id", "=", ctx.orgId)
      .orderBy("p.full_name")
      .execute();
    return sectors.map((s) => ({
      ...s,
      members: members
        .filter((m) => m.sector_id === s.id)
        .map((m) => ({ user_id: m.user_id, is_supervisor: m.is_supervisor, name: m.full_name || m.email || "Sem nome" })),
    }));
  });
}

export type SectorRow = Awaited<ReturnType<typeof listSectors>>[number];

export async function createSector(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "sectors.manage");
  const data = sectorSchema.parse(input);
  return pg(
    db(ctx, (trx) =>
      trx
        .insertInto("sectors")
        .values({ organization_id: ctx.orgId, name: data.name, round_robin: data.round_robin })
        .returning(["id"])
        .executeTakeFirstOrThrow(),
    ),
  ).catch((e: unknown) => {
    if (e instanceof AppError && e.code === "conflict") throw new AppError("conflict", "Já existe um setor com este nome.");
    throw e;
  });
}

export async function updateSector(ctx: RequestCtx, sectorId: string, input: unknown) {
  assertCan(ctx, "sectors.manage");
  const id = uuidSchema.parse(sectorId);
  const data = sectorSchema.partial().parse(input);
  const r = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("sectors")
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.round_robin !== undefined ? { round_robin: data.round_robin } : {}),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst(),
    ),
  );
  if (Number(r.numUpdatedRows) === 0) notFound("Setor");
}

/** Arquiva: o setor some das escolhas; as conversas dele voltam a ser "sem setor" na prática. */
export async function archiveSector(ctx: RequestCtx, sectorId: string) {
  assertCan(ctx, "sectors.manage");
  const id = uuidSchema.parse(sectorId);
  await pg(
    db(ctx, async (trx) => {
      await trx
        .updateTable("sectors")
        .set({ archived_at: new Date() })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .execute();
      // Conversas na fila do setor arquivado voltam para a fila geral.
      await trx
        .updateTable("conversations")
        .set({ sector_id: null })
        .where("organization_id", "=", ctx.orgId)
        .where("sector_id", "=", id)
        .where("assignee_kind", "is", null)
        .execute();
    }),
  );
}

export async function addSectorMember(ctx: RequestCtx, sectorId: string, input: unknown) {
  assertCan(ctx, "sectors.manage");
  const id = uuidSchema.parse(sectorId);
  const data = sectorMemberSchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("sector_members")
        .values({ organization_id: ctx.orgId, sector_id: id, user_id: data.user_id, is_supervisor: data.is_supervisor })
        .onConflict((oc) => oc.columns(["sector_id", "user_id"]).doUpdateSet({ is_supervisor: data.is_supervisor }))
        .execute(),
    ),
  );
}

export async function removeSectorMember(ctx: RequestCtx, sectorId: string, userId: string) {
  assertCan(ctx, "sectors.manage");
  await pg(
    db(ctx, (trx) =>
      trx
        .deleteFrom("sector_members")
        .where("organization_id", "=", ctx.orgId)
        .where("sector_id", "=", uuidSchema.parse(sectorId))
        .where("user_id", "=", uuidSchema.parse(userId))
        .execute(),
    ),
  );
}

// ----------------------------------------------------------------------------
// Disponibilidade e capacidade
// ----------------------------------------------------------------------------

/** Atendentes (não leitores) com status, capacidade e conversas abertas. */
export async function listAttendants(ctx: RequestCtx) {
  assertCan(ctx, "inbox.read");
  const rows = await db(ctx, (trx) =>
    trx
      .selectFrom("organization_members as m")
      .leftJoin("profiles as p", "p.id", "m.user_id")
      .leftJoin("attendant_availability as a", (j) =>
        j.onRef("a.user_id", "=", "m.user_id").onRef("a.organization_id", "=", "m.organization_id"),
      )
      .select([
        "m.user_id",
        "m.role",
        "p.full_name",
        "p.email",
        "a.status",
        "a.capacity",
        "a.status_changed_at",
        sql<number>`(select count(*)::int from public.conversations c
                      where c.organization_id = m.organization_id and c.assignee_user_id = m.user_id
                        and c.status in ('open', 'pending'))`.as("open_count"),
      ])
      .where("m.organization_id", "=", ctx.orgId)
      .where("m.status", "=", "active")
      .where("m.role", "<>", "viewer")
      .orderBy("p.full_name")
      .execute(),
  );
  return rows.map((r) => ({
    user_id: r.user_id,
    role: r.role,
    name: r.full_name || r.email || "Sem nome",
    status: r.status ?? ("offline" as const),
    // Sem linha ainda = padrão da tabela (10).
    capacity: r.status === null ? 10 : r.capacity,
    open_count: r.open_count,
  }));
}

export type AttendantRow = Awaited<ReturnType<typeof listAttendants>>[number];

export async function getMyAvailability(ctx: RequestCtx) {
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("attendant_availability")
      .select(["status"])
      .where("organization_id", "=", ctx.orgId)
      .where("user_id", "=", ctx.userId)
      .executeTakeFirst(),
  );
  return row?.status ?? "offline";
}

export async function setMyAvailability(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "inbox.reply");
  const { status } = availabilitySchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("attendant_availability")
        .values({ organization_id: ctx.orgId, user_id: ctx.userId, status })
        .onConflict((oc) => oc.columns(["organization_id", "user_id"]).doUpdateSet({ status }))
        .execute(),
    ),
  );
}

export async function setCapacity(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "sectors.manage");
  const data = capacitySchema.parse(input);
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("attendant_availability")
        .values({ organization_id: ctx.orgId, user_id: data.user_id, capacity: data.capacity })
        .onConflict((oc) => oc.columns(["organization_id", "user_id"]).doUpdateSet({ capacity: data.capacity }))
        .execute(),
    ),
  );
}
