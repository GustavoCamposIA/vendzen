import "server-only";
import {
  AppError,
  PROPOSAL_DEFAULT_VALID_DAYS,
  PROPOSAL_LIMITS,
  catalogItemSchema,
  localDateKey,
  proposalActions,
  proposalEffectiveStatus,
  proposalFileName,
  proposalItemSchema,
  proposalSchema,
  proposalWhatsappText,
  safeEqual,
  uuidSchema,
  type ProposalStatus,
} from "@vendzen/core";
import { proposalViewToken } from "@vendzen/core/pii";
import { sql, withOrg, withService, type Tx } from "@vendzen/db";
import { env } from "@/lib/env";
import { renderProposalPdf, type ProposalPdfData } from "../pdf/proposal-pdf";
import { assertCan, db, type RequestCtx } from "../context";
import { integrationSecretKeys } from "../integrations";
import { hit } from "../rate-limit";
import { notFound, pg } from "./crm-common";
import { sendMessage } from "./conversations";

/**
 * Catálogo e propostas (Fase 14, ADR 0045). Tela e ações por `db(ctx)` (RLS: a proposta segue a
 * visibilidade do contato); o link do cliente confere o HMAC e lê/decide por `withOrg`.
 * Totais e máquina de status ficam no banco; regras dos botões em `propostas.ts` do core.
 */

// ----------------------------------------------------------------------------
// Catálogo
// ----------------------------------------------------------------------------

export async function listCatalog(ctx: RequestCtx, opts: { activeOnly?: boolean } = {}) {
  assertCan(ctx, "leads.read");
  return db(ctx, async (trx) => {
    let q = trx
      .selectFrom("catalog_items")
      .select(["id", "name", "description", "kind", "unit", "sku", "price_cents", "currency", "active", "updated_at"])
      .where("organization_id", "=", ctx.orgId);
    if (opts.activeOnly) q = q.where("active", "=", true);
    const rows = await q.orderBy("active", "desc").orderBy("name").limit(500).execute();
    return rows.map((r) => ({ ...r, price_cents: Number(r.price_cents) }));
  });
}
export type CatalogItem = Awaited<ReturnType<typeof listCatalog>>[number];

export async function saveCatalogItem(ctx: RequestCtx, id: string | null, input: unknown) {
  assertCan(ctx, "catalog.manage");
  const d = catalogItemSchema.parse(input);
  const values = { name: d.name, description: d.description, kind: d.kind, unit: d.unit, sku: d.sku, price_cents: d.price, active: d.active };
  return pg(
    db(ctx, async (trx) => {
      if (id) {
        const r = await trx.updateTable("catalog_items").set(values).where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst();
        if (Number(r.numUpdatedRows) === 0) notFound("Item");
        return id;
      }
      const row = await trx.insertInto("catalog_items").values({ organization_id: ctx.orgId, ...values }).returning("id").executeTakeFirstOrThrow();
      return row.id;
    }),
  );
}

export async function deleteCatalogItem(ctx: RequestCtx, id: string) {
  assertCan(ctx, "catalog.manage");
  const r = await pg(db(ctx, (trx) => trx.deleteFrom("catalog_items").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).executeTakeFirst()));
  if (Number(r.numDeletedRows) === 0) notFound("Item");
}

// ----------------------------------------------------------------------------
// Propostas: leitura
// ----------------------------------------------------------------------------

async function orgInfo(trx: Tx, orgId: string) {
  return trx.selectFrom("organizations").select(["name", "timezone"]).where("id", "=", orgId).executeTakeFirstOrThrow();
}

export async function listProposals(ctx: RequestCtx, filter: { status?: string; contactId?: string; leadId?: string } = {}) {
  assertCan(ctx, "leads.read");
  return db(ctx, async (trx) => {
    const org = await orgInfo(trx, ctx.orgId);
    let q = trx
      .selectFrom("proposals as p")
      .innerJoin("contacts as c", "c.id", "p.contact_id")
      .leftJoin("profiles as u", "u.id", "p.created_by")
      .select(["p.id", "p.number", "p.title", "p.status", "p.valid_until", "p.total_cents", "p.currency", "p.sent_at", "p.viewed_at", "p.created_at", "p.contact_id", "c.name as contact_name", "u.full_name as author_name"])
      .where("p.organization_id", "=", ctx.orgId);
    if (filter.contactId) q = q.where("p.contact_id", "=", uuidSchema.parse(filter.contactId));
    if (filter.leadId) q = q.where("p.lead_id", "=", uuidSchema.parse(filter.leadId));
    if (filter.status && ["rascunho", "enviada", "aceita", "recusada", "expirada"].includes(filter.status)) {
      q = q.where("p.status", "=", filter.status as ProposalStatus);
    }
    const rows = await q.orderBy("p.created_at", "desc").limit(300).execute();
    const today = localDateKey(new Date(), org.timezone);
    return rows.map((r) => ({ ...r, total_cents: Number(r.total_cents), shown_status: proposalEffectiveStatus(r.status, r.valid_until, today) }));
  });
}
export type ProposalListItem = Awaited<ReturnType<typeof listProposals>>[number];

async function loadProposal(trx: Tx, orgId: string, id: string) {
  const p = await trx
    .selectFrom("proposals as p")
    .innerJoin("contacts as c", "c.id", "p.contact_id")
    .leftJoin("leads as l", "l.id", "p.lead_id")
    .leftJoin("profiles as u", "u.id", "p.created_by")
    .select([
      "p.id", "p.number", "p.title", "p.status", "p.valid_until", "p.notes", "p.discount_cents", "p.subtotal_cents", "p.total_cents", "p.currency",
      "p.created_by", "p.created_at", "p.sent_at", "p.viewed_at", "p.decided_at", "p.decision_note", "p.contact_id", "p.lead_id",
      "c.name as contact_name", "l.title as lead_title", "u.full_name as author_name",
    ])
    .where("p.organization_id", "=", orgId)
    .where("p.id", "=", id)
    .executeTakeFirst();
  if (!p) return null;
  const items = await trx
    .selectFrom("proposal_items")
    .select(["id", "catalog_item_id", "description", "quantity", "unit_price_cents", "total_cents", "position"])
    .where("organization_id", "=", orgId)
    .where("proposal_id", "=", id)
    .orderBy("position")
    .orderBy("id")
    .execute();
  const org = await orgInfo(trx, orgId);
  const today = localDateKey(new Date(), org.timezone);
  return {
    ...p,
    discount_cents: Number(p.discount_cents),
    subtotal_cents: Number(p.subtotal_cents),
    total_cents: Number(p.total_cents),
    items: items.map((i) => ({ ...i, unit_price_cents: Number(i.unit_price_cents), total_cents: Number(i.total_cents) })),
    org_name: org.name,
    today,
    shown_status: proposalEffectiveStatus(p.status, p.valid_until, today),
  };
}
export type ProposalDetail = NonNullable<Awaited<ReturnType<typeof loadProposal>>>;

export async function getProposal(ctx: RequestCtx, id: string) {
  assertCan(ctx, "leads.read");
  const p = await db(ctx, (trx) => loadProposal(trx, ctx.orgId, uuidSchema.parse(id)));
  if (!p) notFound("Proposta");
  return { ...p, publicUrl: proposalPublicUrl(p.id) };
}

export function proposalPublicUrl(id: string): string {
  return `${env().APP_URL.replace(/\/$/, "")}/proposta/${id}?t=${proposalViewToken(integrationSecretKeys(), id)}`;
}

function pdfData(p: ProposalDetail): ProposalPdfData {
  return {
    orgName: p.org_name,
    number: p.number,
    title: p.title,
    createdAt: new Date(p.created_at),
    validUntil: p.valid_until,
    contactName: p.contact_name,
    authorName: p.author_name,
    notes: p.notes,
    currency: p.currency,
    items: p.items.map((i) => ({ description: i.description, quantity: i.quantity, unitPriceCents: i.unit_price_cents, totalCents: i.total_cents })),
    subtotalCents: p.subtotal_cents,
    discountCents: p.discount_cents,
    totalCents: p.total_cents,
  };
}

export async function proposalPdf(ctx: RequestCtx, id: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const p = await getProposal(ctx, id);
  return { bytes: await renderProposalPdf(pdfData(p)), filename: proposalFileName(p.number, p.title) };
}

// ----------------------------------------------------------------------------
// Propostas: escrita
// ----------------------------------------------------------------------------

export async function createProposal(ctx: RequestCtx, input: { contact_id: unknown; lead_id?: unknown; title?: unknown }) {
  assertCan(ctx, "proposals.write");
  const contactId = uuidSchema.parse(input.contact_id);
  const leadId = input.lead_id ? uuidSchema.parse(input.lead_id) : null;
  return pg(
    db(ctx, async (trx) => {
      const contact = await trx.selectFrom("contacts").select(["id", "name", "anonymized_at"]).where("organization_id", "=", ctx.orgId).where("id", "=", contactId).executeTakeFirst();
      if (!contact) notFound("Contato");
      if (contact.anonymized_at) throw new AppError("conflict", "Contato anonimizado.");
      let title = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 160) : "";
      if (leadId) {
        const lead = await trx.selectFrom("leads").select(["title", "contact_id"]).where("organization_id", "=", ctx.orgId).where("id", "=", leadId).executeTakeFirst();
        if (!lead || lead.contact_id !== contactId) throw new AppError("validation_failed", "O lead não é deste contato.");
        title ||= lead.title;
      }
      title ||= `Proposta para ${contact.name}`.slice(0, 160);
      const row = await trx
        .insertInto("proposals")
        .values({
          organization_id: ctx.orgId,
          contact_id: contactId,
          lead_id: leadId,
          title,
          valid_until: sql<string>`current_date + ${PROPOSAL_DEFAULT_VALID_DAYS}::int`,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    }),
  );
}

async function draftOrThrow(trx: Tx, orgId: string, id: string) {
  const p = await trx.selectFrom("proposals").select(["id", "status"]).where("organization_id", "=", orgId).where("id", "=", id).executeTakeFirst();
  if (!p) notFound("Proposta");
  if (!proposalActions(p.status).edit) throw new AppError("conflict", "Só o rascunho da proposta pode ser editado. Volte para rascunho antes.");
  return p;
}

export async function updateProposal(ctx: RequestCtx, id: string, input: unknown) {
  assertCan(ctx, "proposals.write");
  const pid = uuidSchema.parse(id);
  const d = proposalSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      await draftOrThrow(trx, ctx.orgId, pid);
      await trx
        .updateTable("proposals")
        .set({ title: d.title, valid_until: d.valid_until, notes: d.notes, discount_cents: d.discount })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", pid)
        .execute();
    }),
  );
}

export async function addProposalItem(ctx: RequestCtx, id: string, input: { catalog_item_id?: unknown; quantity?: unknown; description?: unknown; unit_price?: unknown }) {
  assertCan(ctx, "proposals.write");
  const pid = uuidSchema.parse(id);
  await pg(
    db(ctx, async (trx) => {
      await draftOrThrow(trx, ctx.orgId, pid);
      const count = await trx.selectFrom("proposal_items").select(sql<number>`count(*)::int`.as("n")).where("proposal_id", "=", pid).executeTakeFirstOrThrow();
      if (count.n >= PROPOSAL_LIMITS.items) throw new AppError("validation_failed", `No máximo ${PROPOSAL_LIMITS.items} itens por proposta.`);
      let values: { catalog_item_id: string | null; description: string; quantity: number; unit_price_cents: number };
      if (input.catalog_item_id) {
        const item = await trx
          .selectFrom("catalog_items")
          .select(["id", "name", "price_cents", "active"])
          .where("organization_id", "=", ctx.orgId)
          .where("id", "=", uuidSchema.parse(input.catalog_item_id))
          .executeTakeFirst();
        if (!item || !item.active) notFound("Item do catálogo");
        const qty = proposalItemSchema.shape.quantity.parse(input.quantity || 1);
        values = { catalog_item_id: item.id, description: item.name, quantity: qty, unit_price_cents: Number(item.price_cents) };
      } else {
        const d = proposalItemSchema.parse({ description: input.description, quantity: input.quantity || 1, unit_price: input.unit_price ?? "" });
        values = { catalog_item_id: null, description: d.description, quantity: d.quantity, unit_price_cents: d.unit_price };
      }
      await trx.insertInto("proposal_items").values({ organization_id: ctx.orgId, proposal_id: pid, position: count.n, ...values }).execute();
    }),
  );
}

export async function updateProposalItem(ctx: RequestCtx, id: string, itemId: string, input: unknown) {
  assertCan(ctx, "proposals.write");
  const pid = uuidSchema.parse(id);
  const d = proposalItemSchema.parse(input);
  await pg(
    db(ctx, async (trx) => {
      await draftOrThrow(trx, ctx.orgId, pid);
      const r = await trx
        .updateTable("proposal_items")
        .set({ description: d.description, quantity: d.quantity, unit_price_cents: d.unit_price })
        .where("organization_id", "=", ctx.orgId)
        .where("proposal_id", "=", pid)
        .where("id", "=", uuidSchema.parse(itemId))
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) notFound("Item");
    }),
  );
}

export async function removeProposalItem(ctx: RequestCtx, id: string, itemId: string) {
  assertCan(ctx, "proposals.write");
  const pid = uuidSchema.parse(id);
  await pg(
    db(ctx, async (trx) => {
      await draftOrThrow(trx, ctx.orgId, pid);
      await trx.deleteFrom("proposal_items").where("organization_id", "=", ctx.orgId).where("proposal_id", "=", pid).where("id", "=", uuidSchema.parse(itemId)).execute();
    }),
  );
}

/** A equipe muda o status: voltar para rascunho, ou registrar que o cliente aceitou/recusou por outro canal. */
export async function setProposalStatus(ctx: RequestCtx, id: string, status: "rascunho" | "aceita" | "recusada", note?: string | null) {
  assertCan(ctx, "proposals.write");
  const pid = uuidSchema.parse(id);
  await pg(
    db(ctx, async (trx) => {
      const r = await trx
        .updateTable("proposals")
        .set({ status, ...(status !== "rascunho" ? { decision_note: note?.trim().slice(0, 500) || null } : {}) })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", pid)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) notFound("Proposta");
    }),
  );
}

export async function deleteProposal(ctx: RequestCtx, id: string) {
  assertCan(ctx, "proposals.write");
  const r = await pg(
    db(ctx, (trx) => trx.deleteFrom("proposals").where("organization_id", "=", ctx.orgId).where("id", "=", uuidSchema.parse(id)).where("status", "=", "rascunho").executeTakeFirst()),
  );
  if (Number(r.numDeletedRows) === 0) throw new AppError("conflict", "Só dá para apagar rascunho que você criou (ou sendo gerente).");
}

/**
 * Envia pelo WhatsApp: PDF anexado + texto com o link, na conversa mais recente do contato que a
 * pessoa vê (o envio passa pela fila, anti-ban e STOP como qualquer mensagem). Rascunho vira enviada.
 */
export async function sendProposalWhatsapp(ctx: RequestCtx, id: string) {
  assertCan(ctx, "proposals.write");
  assertCan(ctx, "inbox.reply");
  const p = await getProposal(ctx, id);
  if (!proposalActions(p.status).send) throw new AppError("conflict", "Esta proposta já foi decidida.");
  if (p.items.length === 0) throw new AppError("validation_failed", "Adicione ao menos um item antes de enviar.");
  if (p.shown_status === "expirada") throw new AppError("conflict", "A validade da proposta passou. Volte para rascunho e mude a data.");

  const conv = await db(ctx, (trx) =>
    trx
      .selectFrom("conversations as cv")
      .innerJoin("channel_sessions as ch", "ch.id", "cv.channel_session_id")
      .select(["cv.id"])
      .where("cv.organization_id", "=", ctx.orgId)
      .where("cv.contact_id", "=", p.contact_id)
      .where("ch.archived_at", "is", null)
      .orderBy(sql`cv.last_message_at desc nulls last`)
      .executeTakeFirst(),
  );
  if (!conv) throw new AppError("conflict", "Este contato ainda não tem conversa no WhatsApp com a empresa.");

  const firstName = p.contact_name.trim().split(/\s+/)[0] ?? null;
  const body = proposalWhatsappText({ firstName, number: p.number, title: p.title, totalCents: p.total_cents, currency: p.currency, validUntil: p.valid_until, url: p.publicUrl });
  const bytes = await renderProposalPdf(pdfData(p));
  const file = new File([bytes as BlobPart], proposalFileName(p.number, p.title), { type: "application/pdf" });
  await sendMessage(ctx, conv.id, { body }, file);
  if (p.status === "rascunho") {
    await pg(db(ctx, (trx) => trx.updateTable("proposals").set({ status: "enviada" }).where("organization_id", "=", ctx.orgId).where("id", "=", p.id).execute()));
  }
  return conv.id;
}

// ----------------------------------------------------------------------------
// Link do cliente (sem login)
// ----------------------------------------------------------------------------

async function resolvePublic(id: string, t: string | null): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id) || !t) return null;
  if (!safeEqual(t, proposalViewToken(integrationSecretKeys(), id))) return null;
  const row = await withService("proposta:resolver-empresa", (trx) => trx.selectFrom("proposals").select("organization_id").where("id", "=", id).executeTakeFirst());
  return row?.organization_id ?? null;
}

/** Página pública: confere o HMAC, marca a primeira visualização e a validade vencida. Rascunho não aparece. */
export async function publicProposal(id: string, t: string | null) {
  const orgId = await resolvePublic(id, t);
  if (!orgId) return null;
  return withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
    const p = await loadProposal(trx, org, id);
    if (!p || p.status === "rascunho") return null;
    if (p.status === "enviada") {
      if (p.shown_status === "expirada") {
        await trx.updateTable("proposals").set({ status: "expirada" }).where("organization_id", "=", org).where("id", "=", id).execute();
        p.status = "expirada";
      } else if (!p.viewed_at) {
        await trx.updateTable("proposals").set({ viewed_at: new Date() }).where("organization_id", "=", org).where("id", "=", id).execute();
      }
    }
    // Para o cliente: sem quem criou nem dados internos.
    return { ...p, author_name: null, created_by: null, lead_title: null };
  });
}
export type PublicProposal = NonNullable<Awaited<ReturnType<typeof publicProposal>>>;

export async function publicProposalPdf(id: string, t: string | null) {
  const p = await publicProposal(id, t);
  if (!p) return null;
  return { bytes: await renderProposalPdf(pdfData(p)), filename: proposalFileName(p.number, p.title) };
}

export async function decidePublicProposal(id: string, t: string | null, decision: "aceita" | "recusada", note: string | null, ip: string | null) {
  const r = await hit(`proposta:${ip ?? "?"}`, 600);
  if (r.hits > 20) throw new AppError("rate_limited", "Muitas tentativas. Espere alguns minutos e tente de novo.");
  const orgId = await resolvePublic(id, t);
  if (!orgId) throw new AppError("not_found", "Proposta não encontrada.");
  await pg(
    withOrg({ orgId, actorKind: "system" }, async (trx, org) => {
      const p = await loadProposal(trx, org, id);
      if (!p || p.shown_status !== "enviada") throw new AppError("conflict", "Esta proposta não está mais aberta para resposta.");
      await trx
        .updateTable("proposals")
        .set({ status: decision, decision_note: note?.trim().slice(0, 500) || null })
        .where("organization_id", "=", org)
        .where("id", "=", id)
        .where("status", "=", "enviada")
        .execute();
    }),
  );
}
