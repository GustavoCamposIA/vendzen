import "server-only";
import {
  AppError,
  blockContactSchema,
  contactFiltersSchema,
  createContactSchema,
  isValidCpf,
  normalizePhone,
  onlyDigits,
  phoneSchema,
  updateContactSchema,
  uuidSchema,
} from "@leadify/core";
import { blindIndex, decryptPii, encryptPii } from "@leadify/core/pii";
import { sql } from "@leadify/db";
import { z } from "zod";
import { assertCan, db, type RequestCtx } from "../context";
import { auditEvent } from "./audit-events";
import {
  asOrg,
  checkCustomFields,
  customFieldDefs,
  decodeCursor,
  ensureTags,
  likeTerm,
  notFound,
  page,
  pg,
  piiKeys,
} from "./crm-common";

/**
 * Contatos (pessoas). A visibilidade segue a carteira (ADR 0009) pela RLS.
 * CPF: cifrado + índice cego (ADR 0010); nunca legível pelo papel authenticated.
 */

export const CONTACT_COLUMNS = [
  "c.id",
  "c.name",
  "c.phone_e164",
  "c.email",
  "c.birth_date",
  "c.tags",
  "c.custom_fields",
  "c.source",
  "c.blocked_at",
  "c.blocked_reason",
  "c.anonymized_at",
  "c.merged_into",
  "c.force_human",
  "c.owner_user_id",
  "c.created_at",
  "c.updated_at",
] as const;

function cpfFields(cpf: string | null | undefined) {
  if (cpf === undefined) return {};
  if (cpf === null) return { cpf_enc: null, cpf_hash: null };
  const k = piiKeys();
  return { cpf_enc: encryptPii(k, cpf), cpf_hash: blindIndex(k, "cpf", cpf) };
}

/** Ids de contatos com este CPF (índice cego), lidos como serviço só para filtrar. */
async function idsByCpf(ctx: RequestCtx, cpfDigits: string): Promise<string[]> {
  const hash = blindIndex(piiKeys(), "cpf", cpfDigits);
  const rows = await asOrg(ctx, (trx, org) =>
    trx.selectFrom("contacts").select("id").where("organization_id", "=", org).where("cpf_hash", "=", hash).execute(),
  );
  return rows.map((r) => r.id);
}

export async function listContacts(ctx: RequestCtx, input: unknown) {
  assertCan(ctx, "contacts.read");
  const f = contactFiltersSchema.parse(input ?? {});
  const offset = decodeCursor(f.cursor);
  const q = f.q?.trim();
  const cpfIds = q && isValidCpf(q) ? await idsByCpf(ctx, onlyDigits(q)) : null;

  const rows = await db(ctx, (trx) => {
    let query = trx
      .selectFrom("contacts as c")
      .leftJoin("profiles as o", "o.id", "c.owner_user_id")
      .select([...CONTACT_COLUMNS, "o.full_name as owner_name"])
      .select((eb) =>
        eb
          .selectFrom("leads as l")
          .select(sql<number>`count(*)::int`.as("n"))
          .whereRef("l.contact_id", "=", "c.id")
          .where("l.status", "=", "open")
          .as("open_leads"),
      )
      .where("c.organization_id", "=", ctx.orgId)
      .where("c.merged_into", "is", null);

    if (cpfIds) {
      query = query.where("c.id", "in", cpfIds.length ? cpfIds : ["00000000-0000-0000-0000-000000000000"]);
    } else if (q) {
      const digits = onlyDigits(q);
      const phone = digits.length >= 8 ? normalizePhone(q) : null;
      query = query.where((eb) =>
        eb.or([
          eb(sql`app.search_norm(c.name)`, "like", sql`app.search_norm(${likeTerm(q)})`),
          eb("c.email", "ilike", likeTerm(q)),
          ...(digits.length >= 4 ? [eb("c.phone_e164", "like", likeTerm(digits))] : []),
          ...(phone ? [eb("c.phone_e164", "=", phone)] : []),
        ]),
      );
    }
    if (f.tag) query = query.where(sql<boolean>`${f.tag} = any(c.tags)`);
    if (f.owner === "me") query = query.where("c.owner_user_id", "=", ctx.userId);
    else if (f.owner === "none") query = query.where("c.owner_user_id", "is", null);
    else if (f.owner) query = query.where("c.owner_user_id", "=", f.owner);
    if (f.blocked !== undefined) query = query.where("c.blocked_at", f.blocked ? "is not" : "is", null);

    return query
      .orderBy("c.created_at", "desc")
      .orderBy("c.id")
      .limit(f.limit + 1)
      .offset(offset)
      .execute();
  });
  return page(rows, f.limit, offset);
}

export async function getContact(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "contacts.read");
  const id = uuidSchema.parse(contactId);
  const data = await db(ctx, async (trx) => {
    const contact = await trx
      .selectFrom("contacts as c")
      .leftJoin("profiles as o", "o.id", "c.owner_user_id")
      .select([...CONTACT_COLUMNS, "o.full_name as owner_name"])
      .where("c.organization_id", "=", ctx.orgId)
      .where("c.id", "=", id)
      .executeTakeFirst();
    if (!contact) return null;
    const [phones, companies, leads, defs] = await Promise.all([
      trx
        .selectFrom("contact_phones")
        .select(["id", "phone_e164", "label"])
        .where("organization_id", "=", ctx.orgId)
        .where("contact_id", "=", id)
        .orderBy("created_at")
        .execute(),
      trx
        .selectFrom("company_people as cp")
        .innerJoin("companies as co", "co.id", "cp.company_id")
        .select(["cp.id as link_id", "co.id", "co.name", "cp.role_title", "cp.is_primary"])
        .where("cp.organization_id", "=", ctx.orgId)
        .where("cp.contact_id", "=", id)
        .execute(),
      trx
        .selectFrom("leads as l")
        .innerJoin("stages as s", "s.id", "l.stage_id")
        .innerJoin("pipelines as p", "p.id", "l.pipeline_id")
        .select(["l.id", "l.title", "l.status", "l.value_cents", "l.currency", "s.name as stage_name", "s.color", "p.name as pipeline_name", "l.updated_at"])
        .where("l.organization_id", "=", ctx.orgId)
        .where("l.contact_id", "=", id)
        .orderBy("l.updated_at", "desc")
        .execute(),
      customFieldDefs(trx, ctx.orgId, "contact"),
    ]);
    return { contact, phones, companies, leads, defs };
  });
  if (!data) notFound("Contato");
  // Só a existência do CPF; o valor é revelado sob demanda (e auditado).
  const cpf = await asOrg(ctx, (trx, org) =>
    trx
      .selectFrom("contacts")
      .select(sql<boolean>`cpf_enc is not null`.as("has"))
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .executeTakeFirst(),
  );
  return { ...data, hasCpf: Boolean(cpf?.has) };
}

/** Revela o CPF (permissão contacts.pii) e registra quem viu. */
export async function revealCpf(ctx: RequestCtx, contactId: string): Promise<string | null> {
  assertCan(ctx, "contacts.pii");
  const id = uuidSchema.parse(contactId);
  const visible = await db(ctx, (trx) =>
    trx.selectFrom("contacts").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst(),
  );
  if (!visible) notFound("Contato");
  return asOrg(ctx, async (trx, org) => {
    const row = await trx
      .selectFrom("contacts")
      .select("cpf_enc")
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row?.cpf_enc) return null;
    await auditEvent(trx, {
      action: "contacts.cpf_revealed",
      entity: "contacts",
      entityId: id,
      actorId: ctx.actorKind === "user" ? ctx.userId : null,
      orgId: org,
      requestId: ctx.requestId,
    });
    return decryptPii(piiKeys(), row.cpf_enc);
  });
}

export async function createContact(ctx: RequestCtx, input: unknown, source = "manual") {
  assertCan(ctx, "contacts.write");
  const data = createContactSchema.parse(input);
  if (data.owner_user_id && data.owner_user_id !== ctx.userId) assertCan(ctx, "leads.assign");
  return pg(
    db(ctx, async (trx) => {
      const defs = await customFieldDefs(trx, ctx.orgId, "contact");
      const custom = checkCustomFields(defs, data.custom_fields ?? {});
      await ensureTags(trx, ctx.orgId, data.tags);
      return trx
        .insertInto("contacts")
        .values({
          organization_id: ctx.orgId,
          name: data.name,
          phone_e164: data.phone ?? null,
          email: data.email ?? null,
          birth_date: data.birth_date ?? null,
          tags: data.tags ?? [],
          custom_fields: JSON.stringify(custom),
          owner_user_id: data.owner_user_id === undefined ? (ctx.role === "agent" ? ctx.userId : null) : data.owner_user_id,
          force_human: data.force_human ?? false,
          source,
          created_by: ctx.userId,
          ...cpfFields(data.cpf),
        })
        .returning(["id", "name"])
        .executeTakeFirstOrThrow();
    }),
  );
}

export async function updateContact(ctx: RequestCtx, contactId: string, input: unknown) {
  assertCan(ctx, "contacts.write");
  const id = uuidSchema.parse(contactId);
  const data = updateContactSchema.parse(input);
  if (data.owner_user_id !== undefined && data.owner_user_id !== ctx.userId) assertCan(ctx, "leads.assign");
  return pg(
    db(ctx, async (trx) => {
      const current = await trx
        .selectFrom("contacts")
        .select(["id", "custom_fields", "owner_user_id"])
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .executeTakeFirst();
      if (!current) notFound("Contato");
      if (data.owner_user_id !== undefined && current.owner_user_id && current.owner_user_id !== ctx.userId) {
        assertCan(ctx, "leads.assign");
      }
      const defs = await customFieldDefs(trx, ctx.orgId, "contact");
      const custom =
        data.custom_fields !== undefined
          ? checkCustomFields(defs, data.custom_fields, { partial: true, current: current.custom_fields as Record<string, unknown> })
          : undefined;
      await ensureTags(trx, ctx.orgId, data.tags);
      const row = await trx
        .updateTable("contacts")
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.phone !== undefined ? { phone_e164: data.phone } : {}),
          ...(data.email !== undefined ? { email: data.email } : {}),
          ...(data.birth_date !== undefined ? { birth_date: data.birth_date } : {}),
          ...(data.tags !== undefined ? { tags: data.tags } : {}),
          ...(custom !== undefined ? { custom_fields: JSON.stringify(custom) } : {}),
          ...(data.owner_user_id !== undefined ? { owner_user_id: data.owner_user_id } : {}),
          ...(data.force_human !== undefined ? { force_human: data.force_human } : {}),
          ...cpfFields(data.cpf),
        })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning(["id", "name"])
        .executeTakeFirst();
      if (!row) throw new AppError("forbidden", "Sem permissão para alterar este contato.");
      return row;
    }),
  );
}

export async function setContactBlocked(ctx: RequestCtx, contactId: string, input: unknown) {
  assertCan(ctx, "contacts.write");
  const id = uuidSchema.parse(contactId);
  const data = blockContactSchema.parse(input);
  const row = await pg(
    db(ctx, (trx) =>
      trx
        .updateTable("contacts")
        .set({ blocked_at: data.blocked ? new Date() : null, blocked_reason: data.blocked ? (data.reason ?? null) : null })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirst(),
    ),
  );
  if (!row) notFound("Contato");
}

export async function addContactPhone(ctx: RequestCtx, contactId: string, input: unknown) {
  assertCan(ctx, "contacts.write");
  const id = uuidSchema.parse(contactId);
  const data = z.object({ phone: phoneSchema, label: z.string().trim().max(30).default("") }).parse(input);
  if (!data.phone) throw new AppError("validation_failed", "Informe o telefone.");
  const phone = data.phone;
  await pg(
    db(ctx, (trx) =>
      trx
        .insertInto("contact_phones")
        .values({ organization_id: ctx.orgId, contact_id: id, phone_e164: phone, label: data.label })
        .execute(),
    ),
  );
}

export async function removeContactPhone(ctx: RequestCtx, phoneId: string) {
  assertCan(ctx, "contacts.write");
  const id = uuidSchema.parse(phoneId);
  await db(ctx, (trx) =>
    trx.deleteFrom("contact_phones").where("organization_id", "=", ctx.orgId).where("id", "=", id).execute(),
  );
}

/** Junta dois contatos (manager+): o segundo vira apontador para o primeiro. */
export async function mergeContacts(ctx: RequestCtx, keepId: string, mergeId: string) {
  assertCan(ctx, "contacts.merge");
  const keep = uuidSchema.parse(keepId);
  const merge = uuidSchema.parse(mergeId);
  if (keep === merge) throw new AppError("validation_failed", "Escolha dois contatos diferentes.");
  await pg(db(ctx, (trx) => sql`select public.merge_contacts(${keep}, ${merge})`.execute(trx)));
}

/**
 * LGPD: anonimiza em vez de apagar (os leads e a auditoria continuam, sem dados pessoais).
 * Exige contacts.delete (manager+) e que o usuário enxergue o contato.
 */
export async function anonymizeContact(ctx: RequestCtx, contactId: string) {
  assertCan(ctx, "contacts.delete");
  const id = uuidSchema.parse(contactId);
  const visible = await db(ctx, (trx) =>
    trx.selectFrom("contacts").select("id").where("organization_id", "=", ctx.orgId).where("id", "=", id).executeTakeFirst(),
  );
  if (!visible) notFound("Contato");
  await asOrg(ctx, async (trx, org) => {
    await trx.deleteFrom("contact_phones").where("organization_id", "=", org).where("contact_id", "=", id).execute();
    await trx
      .updateTable("contacts")
      .set({
        name: "Contato anonimizado",
        phone_e164: null,
        email: null,
        cpf_enc: null,
        cpf_hash: null,
        birth_date: null,
        address: JSON.stringify({}),
        custom_fields: JSON.stringify({}),
        tags: [],
        source_meta: JSON.stringify({}),
        anonymized_at: new Date(),
      })
      .where("organization_id", "=", org)
      .where("id", "=", id)
      .execute();
    // Fase 4b: o que a IA tirou das mídias (transcrição, descrição) e o que ela leu/buscou também sai.
    const conversations = trx.selectFrom("conversations").select("id").where("organization_id", "=", org).where("contact_id", "=", id);
    const runs = trx.selectFrom("ai_agent_runs").select("id").where("organization_id", "=", org).where("conversation_id", "in", conversations);
    await trx.updateTable("messages").set({ derived_text: null }).where("organization_id", "=", org).where("conversation_id", "in", conversations).where("derived_text", "is not", null).execute();
    await trx.deleteFrom("knowledge_searches").where("organization_id", "=", org).where("run_id", "in", runs).execute();
    await trx.deleteFrom("agent_turn_traces").where("organization_id", "=", org).where("run_id", "in", runs).execute();
  });
}

/** Busca rápida para seletores (novo lead, vincular a empresa, juntar). */
export async function searchContactOptions(ctx: RequestCtx, q: string) {
  const { items } = await listContacts(ctx, { q, limit: 10 });
  return items.map((c) => ({ id: c.id, name: c.name, phone_e164: c.phone_e164, email: c.email }));
}
