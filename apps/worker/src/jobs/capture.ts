import {
  EMAIL_RE,
  extractCapture,
  isSpamSubmission,
  normalizePhone,
  parseMoneyToCents,
  phoneVariants,
  rankForTop,
  stripFormMeta,
  type CaptureTemplate,
  type CapturedLead,
} from "@vendzen/core";
import { sql, withOrg, type Job, type Tx } from "@vendzen/db";
import { logger } from "../logger";
import { payloadOf, PermanentError } from "./shared";

/**
 * Captação (Fase 5, ADR 0022): a rota pública /api/capture/{token} só valida e grava o corpo
 * cru em `event_log` (source = 'capture') + o recebimento em `webhook_lead_captures`. Aqui o
 * payload vira contato (sem duplicar por telefone/e-mail), lead na etapa da fonte, tags e
 * consentimento. Tudo numa transação: o gatilho de automação `capture.received` sai do
 * update da captação para `processado`, no mesmo commit.
 */

/** O que a rota grava em `event_log.payload`. */
export type CaptureEventPayload = {
  body: unknown;
  content_type?: string;
  received_at?: string;
};

type Source = {
  id: string;
  name: string;
  kind: "formulario" | "webhook";
  template: CaptureTemplate;
  mapping: Record<string, string>;
  pipeline_id: string;
  stage_id: string;
  lead_mode: "reaproveitar_aberto" | "sempre_novo";
  owner_mode: "nenhum" | "fixo" | "rodizio";
  owner_user_id: string | null;
  owner_pool: string[];
  tags: string[];
  legal_basis: "consentimento" | "legitimo_interesse";
  consent_text: string;
  active: boolean;
};

type Outcome = {
  status: "processado" | "ignorado";
  reason: string | null;
  contact_id?: string | null;
  lead_id?: string | null;
  contact_created?: boolean;
  lead_created?: boolean;
  fields?: unknown;
};

export async function processCapture(job: Job): Promise<void> {
  const { event_id: eventId } = payloadOf<{ event_id?: string }>(job);
  if (!job.organization_id || !eventId) throw new PermanentError("Job sem organização ou event_id.");
  const orgId = job.organization_id;
  try {
    await withOrg({ orgId }, (trx, org) => processInTx(trx, org, eventId));
  } catch (e) {
    // Última tentativa (ou erro permanente): a captação aparece como erro na tela.
    if (e instanceof PermanentError || job.attempts >= job.max_attempts) {
      await withOrg({ orgId }, async (trx, org) => {
        await trx
          .updateTable("webhook_lead_captures")
          .set({ status: "erro", reason: (e as Error).message.slice(0, 300), processed_at: new Date() })
          .where("organization_id", "=", org)
          .where("event_id", "=", eventId)
          .execute();
        await trx
          .updateTable("event_log")
          .set({ processed_at: new Date(), error: (e as Error).message.slice(0, 500) })
          .where("organization_id", "=", org)
          .where("id", "=", eventId)
          .execute();
      }).catch((err) => logger.error({ err: (err as Error).message }, "falha ao marcar captação com erro"));
    }
    throw e;
  }
}

async function processInTx(trx: Tx, org: string, eventId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`capture:${eventId}`}))`.execute(trx);
  const ev = await trx
    .selectFrom("event_log")
    .select(["id", "payload", "processed_at", "webhook_source_id", "received_at"])
    .where("organization_id", "=", org)
    .where("id", "=", eventId)
    .where("source", "=", "capture")
    .executeTakeFirst();
  if (!ev || ev.processed_at) return;
  const capture = await trx
    .selectFrom("webhook_lead_captures")
    .select(["id", "status", "is_test"])
    .where("organization_id", "=", org)
    .where("event_id", "=", eventId)
    .executeTakeFirst();
  if (!capture) throw new PermanentError("Captação não encontrada para o evento.");

  const source = ev.webhook_source_id
    ? ((await trx
        .selectFrom("webhook_sources")
        .select([
          "id",
          "name",
          "kind",
          "template",
          "mapping",
          "pipeline_id",
          "stage_id",
          "lead_mode",
          "owner_mode",
          "owner_user_id",
          "owner_pool",
          "tags",
          "legal_basis",
          "consent_text",
          "active",
        ])
        .where("organization_id", "=", org)
        .where("id", "=", ev.webhook_source_id)
        .executeTakeFirst()) as Source | undefined)
    : undefined;

  const outcome = await handle(trx, org, ev, source, capture.is_test);

  await trx
    .updateTable("webhook_lead_captures")
    .set({
      status: outcome.status,
      reason: outcome.reason,
      contact_id: outcome.contact_id ?? null,
      lead_id: outcome.lead_id ?? null,
      contact_created: outcome.contact_created ?? false,
      lead_created: outcome.lead_created ?? false,
      ...(outcome.fields !== undefined ? { fields: JSON.stringify(outcome.fields) } : {}),
      processed_at: new Date(),
    })
    .where("organization_id", "=", org)
    .where("id", "=", capture.id)
    .execute();
  await trx
    .updateTable("event_log")
    .set({ processed_at: new Date(), error: outcome.status === "ignorado" ? outcome.reason : null })
    .where("organization_id", "=", org)
    .where("id", "=", eventId)
    .execute();
}

async function handle(
  trx: Tx,
  org: string,
  ev: { payload: unknown; received_at: Date | string },
  source: Source | undefined,
  isTest: boolean,
): Promise<Outcome> {
  if (!source) return { status: "ignorado", reason: "A fonte foi apagada." };
  if (!source.active && !isTest) return { status: "ignorado", reason: "A fonte está desativada." };

  const payload = (ev.payload ?? {}) as CaptureEventPayload;
  const body = payload.body && typeof payload.body === "object" ? (payload.body as Record<string, unknown>) : {};
  const receivedAt = new Date(payload.received_at ?? ev.received_at);
  const spam = isSpamSubmission(body, receivedAt);
  if (spam) return { status: "ignorado", reason: spam };

  const lead = extractCapture(stripFormMeta(body), source.mapping ?? {}, source.template);
  const phone = normalizePhone(lead.phone);
  const email = lead.email && EMAIL_RE.test(lead.email) ? lead.email : null;
  const fields = summarize(lead, phone, email);
  if (!phone && !email) return { status: "ignorado", reason: "Sem telefone nem e-mail válido.", fields };

  // Lead de teste (botão "Testar") leva a tag `teste`, para achar e apagar depois.
  const tags = [...new Set([...(source.tags ?? []), ...lead.tags, ...(isTest ? ["teste"] : [])].map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
  if (tags.length) {
    await trx
      .insertInto("tags")
      .values(tags.map((name) => ({ organization_id: org, name })))
      .onConflict((oc) => oc.columns(["organization_id", "name"]).doNothing())
      .execute();
  }

  const custom = await splitCustom(trx, org, lead.custom);
  const consent = {
    legal_basis: source.legal_basis,
    text: source.consent_text || null,
    accepted: source.legal_basis === "consentimento" ? consentAccepted(body) : null,
    source: "captacao",
    source_id: source.id,
    page_url: lead.page_url,
    at: receivedAt.toISOString(),
  };

  const contact = await upsertContact(trx, org, source, lead, phone, email, tags, custom.contact, consent);
  const company = lead.company ? await linkCompany(trx, org, lead.company, contact.id) : null;
  const leadRow = await upsertLead(trx, org, source, lead, contact, company, tags, custom.lead);

  return {
    status: "processado",
    reason: null,
    contact_id: contact.id,
    lead_id: leadRow?.id ?? null,
    contact_created: contact.created,
    lead_created: leadRow?.created ?? false,
    fields,
  };
}

/** O que a tela mostra do que foi extraído (sem o corpo cru). */
function summarize(lead: CapturedLead, phone: string | null, email: string | null) {
  return {
    name: lead.name,
    phone,
    phone_raw: phone ? null : lead.phone,
    email,
    company: lead.company,
    value: lead.value,
    note: lead.note ? lead.note.slice(0, 500) : null,
    tags: lead.tags,
    utm: lead.utm,
    page_url: lead.page_url,
    custom: lead.custom,
  };
}

/** Caixa de consentimento do formulário marcada (`consentimento=sim`, `consent=true`…). */
function consentAccepted(body: Record<string, unknown>): boolean | null {
  for (const k of ["consentimento", "consent", "lgpd", "aceite"]) {
    if (k in body) {
      const v = String(body[k] ?? "").trim().toLowerCase();
      return ["sim", "true", "1", "on", "yes", "aceito"].includes(v);
    }
  }
  return null;
}

/** Campos personalizados vão para o contato ou o lead, conforme a definição (os sem definição são ignorados). */
async function splitCustom(trx: Tx, org: string, custom: Record<string, string>) {
  const out = { contact: {} as Record<string, string>, lead: {} as Record<string, string> };
  const keys = Object.keys(custom);
  if (!keys.length) return out;
  const defs = await trx
    .selectFrom("custom_field_defs")
    .select(["key", "entity"])
    .where("organization_id", "=", org)
    .where("key", "in", keys)
    .where("archived_at", "is", null)
    .where("entity", "in", ["contact", "lead"])
    .execute();
  for (const k of keys) {
    const defsFor = defs.filter((d) => d.key === k);
    const target = defsFor.find((d) => d.entity === "contact") ? "contact" : defsFor.find((d) => d.entity === "lead") ? "lead" : null;
    if (target) out[target][k] = custom[k]!.slice(0, 500);
  }
  return out;
}

type ContactRef = { id: string; name: string; owner_user_id: string | null; created: boolean };

export async function findContact(trx: Tx, org: string, phone: string | null, email: string | null) {
  const base = () =>
    trx
      .selectFrom("contacts")
      .select(["id", "name", "phone_e164", "email", "owner_user_id"])
      .where("organization_id", "=", org)
      .where("merged_into", "is", null)
      .where("anonymized_at", "is", null);
  if (phone) {
    const variants = phoneVariants(phone);
    const byPhone =
      (await base().where("phone_e164", "in", variants).orderBy("created_at").executeTakeFirst()) ??
      (await trx
        .selectFrom("contact_phones as p")
        .innerJoin("contacts as c", "c.id", "p.contact_id")
        .select(["c.id", "c.name", "c.phone_e164", "c.email", "c.owner_user_id"])
        .where("p.organization_id", "=", org)
        .where("p.phone_e164", "in", variants)
        .where("c.merged_into", "is", null)
        .where("c.anonymized_at", "is", null)
        .executeTakeFirst());
    if (byPhone) return byPhone;
  }
  if (email) {
    return base().where(sql<boolean>`lower(email) = ${email}`).orderBy("created_at").executeTakeFirst();
  }
  return undefined;
}

async function upsertContact(
  trx: Tx,
  org: string,
  source: Source,
  lead: CapturedLead,
  phone: string | null,
  email: string | null,
  tags: string[],
  custom: Record<string, string>,
  consent: Record<string, unknown>,
): Promise<ContactRef> {
  const consentPatch = sql`jsonb_build_object('captacao', ${JSON.stringify(consent)}::jsonb)`;
  const existing = await findContact(trx, org, phone, email);
  if (existing) {
    // Só preenche o que está vazio; tags somam; consentimento registra a última captação.
    await trx
      .updateTable("contacts")
      .set({
        name: existing.name?.trim() ? existing.name : (lead.name ?? existing.name),
        phone_e164: existing.phone_e164 ?? phone,
        email: existing.email ?? email,
        tags: sql`(select coalesce(array_agg(distinct t), '{}') from unnest(tags || ${tags}::text[]) t)`,
        custom_fields: sql`${JSON.stringify(custom)}::jsonb || custom_fields`,
        consent: sql`consent || ${consentPatch}`,
      })
      .where("organization_id", "=", org)
      .where("id", "=", existing.id)
      .execute();
    return { id: existing.id, name: existing.name, owner_user_id: existing.owner_user_id, created: false };
  }
  const name = (lead.name || email || phone || "Lead do site").slice(0, 160);
  const created = await trx
    .insertInto("contacts")
    .values({
      organization_id: org,
      name,
      phone_e164: phone,
      email,
      tags,
      custom_fields: JSON.stringify(custom),
      source: source.kind === "formulario" ? "formulario" : "webhook",
      source_meta: JSON.stringify({ webhook_source_id: source.id, utm: lead.utm, page_url: lead.page_url }),
      consent: sql`${consentPatch}`,
    })
    .returning(["id", "name", "owner_user_id"])
    .executeTakeFirstOrThrow();
  return { ...created, created: true };
}

async function linkCompany(trx: Tx, org: string, name: string, contactId: string): Promise<string> {
  const company =
    (await trx
      .selectFrom("companies")
      .select("id")
      .where("organization_id", "=", org)
      .where(sql<boolean>`app.search_norm(name) = app.search_norm(${name})`)
      .executeTakeFirst()) ??
    (await trx.insertInto("companies").values({ organization_id: org, name }).returning("id").executeTakeFirstOrThrow());
  await trx
    .insertInto("company_people")
    .values({ organization_id: org, company_id: company.id, contact_id: contactId })
    .onConflict((oc) => oc.columns(["company_id", "contact_id"]).doNothing())
    .execute();
  return company.id;
}

async function upsertLead(
  trx: Tx,
  org: string,
  source: Source,
  lead: CapturedLead,
  contact: ContactRef,
  companyId: string | null,
  tags: string[],
  custom: Record<string, string>,
): Promise<{ id: string; created: boolean } | null> {
  // A etapa pode ter sido apagada/arquivada depois de a fonte ser salva: o FK protege, mas confere o funil.
  const stage = await trx
    .selectFrom("stages as s")
    .innerJoin("pipelines as p", "p.id", "s.pipeline_id")
    .select(["s.id"])
    .where("s.organization_id", "=", org)
    .where("s.id", "=", source.stage_id)
    .where("p.archived_at", "is", null)
    .executeTakeFirst();
  if (!stage) throw new PermanentError("A etapa de destino da fonte não existe mais (ou o funil foi arquivado).");

  if (source.lead_mode === "reaproveitar_aberto") {
    const open = await trx
      .selectFrom("leads")
      .select("id")
      .where("organization_id", "=", org)
      .where("contact_id", "=", contact.id)
      .where("pipeline_id", "=", source.pipeline_id)
      .where("status", "=", "open")
      .orderBy("created_at", "desc")
      .executeTakeFirst();
    if (open) {
      await trx
        .updateTable("leads")
        .set({
          tags: sql`(select coalesce(array_agg(distinct t), '{}') from unnest(tags || ${tags}::text[]) t)`,
          custom_fields: sql`${JSON.stringify(custom)}::jsonb || custom_fields`,
          ...(companyId ? { company_id: sql`coalesce(company_id, ${companyId}::uuid)` } : {}),
        })
        .where("organization_id", "=", org)
        .where("id", "=", open.id)
        .execute();
      if (lead.note) await addNote(trx, org, open.id, lead.note, source.name);
      return { id: open.id, created: false };
    }
  }

  const first = await trx
    .selectFrom("leads")
    .select("rank")
    .where("organization_id", "=", org)
    .where("stage_id", "=", source.stage_id)
    .orderBy("rank")
    .limit(1)
    .executeTakeFirst();
  const owner = await pickOwner(trx, org, source, contact);
  const cents = lead.value ? parseMoneyToCents(lead.value) : null;
  const created = await trx
    .insertInto("leads")
    .values({
      organization_id: org,
      pipeline_id: source.pipeline_id,
      stage_id: source.stage_id,
      contact_id: contact.id,
      company_id: companyId,
      title: (lead.name || contact.name).slice(0, 160),
      rank: rankForTop(first?.rank ?? null),
      value_cents: cents && cents > 0 ? cents : 0,
      owner_user_id: owner,
      tags,
      custom_fields: JSON.stringify(custom),
      source: "webhook",
      source_meta: JSON.stringify({ webhook_source_id: source.id, utm: lead.utm, page_url: lead.page_url }),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (lead.note) await addNote(trx, org, created.id, lead.note, source.name);
  return { id: created.id, created: true };
}

async function addNote(trx: Tx, org: string, leadId: string, note: string, sourceName: string) {
  await trx
    .insertInto("lead_notes")
    .values({ organization_id: org, lead_id: leadId, body: `Mensagem recebida por "${sourceName}":\n${note}`.slice(0, 4000), author_id: null })
    .execute();
}

/** Responsável do lead novo: fixo, rodízio (quem recebeu lead desta fonte há mais tempo) ou o dono do contato. */
async function pickOwner(trx: Tx, org: string, source: Source, contact: ContactRef): Promise<string | null> {
  const activeMembers = async (ids: string[]) =>
    ids.length
      ? (
          await trx
            .selectFrom("organization_members")
            .select("user_id")
            .where("organization_id", "=", org)
            .where("user_id", "in", ids)
            .where("status", "=", "active")
            .where("role", "in", ["agent", "manager", "admin"])
            .execute()
        ).map((r) => r.user_id)
      : [];

  if (source.owner_mode === "fixo" && source.owner_user_id) {
    const [ok] = await activeMembers([source.owner_user_id]);
    if (ok) return ok;
  }
  if (source.owner_mode === "rodizio") {
    const active = new Set(await activeMembers(source.owner_pool ?? []));
    const pool = (source.owner_pool ?? []).filter((id) => active.has(id));
    if (pool.length) {
      // Trava por fonte: duas captações simultâneas não escolhem a mesma pessoa.
      await sql`select pg_advisory_xact_lock(hashtext(${`capture-rr:${source.id}`}))`.execute(trx);
      const last = await trx
        .selectFrom("leads")
        .select(["owner_user_id", sql<Date>`max(created_at)`.as("last_at")])
        .where("organization_id", "=", org)
        .where("owner_user_id", "in", pool)
        .where(sql<boolean>`source_meta->>'webhook_source_id' = ${source.id}`)
        .groupBy("owner_user_id")
        .execute();
      const lastAt = new Map(last.map((r) => [r.owner_user_id, new Date(r.last_at).getTime()]));
      // Quem nunca recebeu vem primeiro (na ordem do pool); depois, quem recebeu há mais tempo.
      return [...pool].sort((a, b) => (lastAt.get(a) ?? -1) - (lastAt.get(b) ?? -1) || pool.indexOf(a) - pool.indexOf(b))[0]!;
    }
  }
  return contact.owner_user_id;
}
