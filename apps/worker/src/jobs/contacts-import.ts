import {
  importMappingSchema,
  importOptionsSchema,
  mapRow,
  parseCsv,
  rankForTop,
  roleAtLeast,
  validateCustomFields,
  type CustomFieldDefLike,
  type MappedRow,
} from "@vendzen/core";
import { blindIndex, derivePiiKeys, encryptPii, type PiiKeys } from "@vendzen/core/pii";
import { sql, withOrg, type Job, type Tx } from "@vendzen/db";
import { payloadOf, PermanentError } from "./shared";

/**
 * Importação de contatos (ADR 0008). Processa em lotes de BATCH linhas, cada linha num
 * savepoint: uma linha ruim não derruba o lote. O progresso fica em `imports`, então uma
 * nova tentativa continua de onde parou. Ao terminar, o arquivo é apagado (LGPD).
 */

const BATCH = 250;
const MAX_ERRORS_KEPT = 500;

type RowError = { row: number; message: string };

export async function importContacts(job: Job): Promise<void> {
  const { import_id: importId } = payloadOf<{ import_id?: string }>(job);
  if (!job.organization_id || !importId) throw new PermanentError("Job de importação sem organização ou import_id.");
  const orgId = job.organization_id;

  const imp = await withOrg({ orgId }, (trx, org) =>
    trx.selectFrom("imports").selectAll().where("id", "=", importId).where("organization_id", "=", org).executeTakeFirst(),
  );
  if (!imp) throw new PermanentError("Importação não encontrada.");
  if (imp.status === "canceled" || imp.status === "done") return;
  if (!imp.source_text || !imp.created_by) throw new PermanentError("Importação sem arquivo ou sem autor.");

  // Quem iniciou ainda pode importar? (pode ter sido rebaixado ou removido nesse meio-tempo)
  const creator = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("organization_members")
      .select(["role", "status"])
      .where("organization_id", "=", org)
      .where("user_id", "=", imp.created_by!)
      .executeTakeFirst(),
  );
  if (!creator || creator.status !== "active" || !roleAtLeast(creator.role, "manager")) {
    await fail(orgId, importId, "Quem iniciou a importação não tem mais permissão para importar.");
    return;
  }

  const mappingParsed = importMappingSchema.safeParse(imp.mapping);
  const optionsParsed = importOptionsSchema.safeParse(imp.options);
  if (!mappingParsed.success || !optionsParsed.success) {
    await fail(orgId, importId, "Mapeamento de colunas inválido.");
    return;
  }
  const mapping = mappingParsed.data;
  const options = optionsParsed.data;
  const { rows } = parseCsv(imp.source_text);

  // Contexto de auditoria: o autor da importação é o ator (actor_kind = user).
  const ctx = { orgId, actorKind: "user" as const, actorId: imp.created_by, requestId: `job_${job.id}` };

  const setup = await withOrg(ctx, async (trx, org) => {
    await trx
      .updateTable("imports")
      .set({ status: "running", started_at: imp.started_at ?? new Date(), total_rows: rows.length })
      .where("id", "=", importId)
      .where("organization_id", "=", org)
      .execute();
    const defs = await trx
      .selectFrom("custom_field_defs")
      .select(["key", "label", "type", "options", "required", "archived_at"])
      .where("organization_id", "=", org)
      .where("entity", "=", "contact")
      .execute();
    let leadTarget: { pipelineId: string; stageId: string } | null = null;
    if (options.create_lead_stage_id) {
      const st = await trx
        .selectFrom("stages")
        .select(["id", "pipeline_id"])
        .where("organization_id", "=", org)
        .where("id", "=", options.create_lead_stage_id)
        .executeTakeFirst();
      if (st) leadTarget = { pipelineId: st.pipeline_id, stageId: st.id };
    }
    return { defs: defs as CustomFieldDefLike[], leadTarget };
  });

  const needsPii = mapping.includes("cpf");
  const keys = needsPii ? derivePiiKeys(process.env.DATA_ENCRYPTION_KEY) : null;

  let processed = imp.processed_rows;
  let errors = (Array.isArray(imp.errors) ? imp.errors : []) as RowError[];
  const counts = { created: imp.created_count, updated: imp.updated_count, skipped: imp.skipped_count, failed: imp.error_count };

  while (processed < rows.length) {
    // Cancelada no meio? Para no próximo lote.
    const current = await withOrg({ orgId }, (trx, org) =>
      trx.selectFrom("imports").select("status").where("id", "=", importId).where("organization_id", "=", org).executeTakeFirst(),
    );
    if (!current || current.status === "canceled") return;

    const slice = rows.slice(processed, processed + BATCH);
    await withOrg(ctx, async (trx, org) => {
      let firstRank: string | null = null;
      if (setup.leadTarget) {
        const first = await trx
          .selectFrom("leads")
          .select("rank")
          .where("organization_id", "=", org)
          .where("stage_id", "=", setup.leadTarget.stageId)
          .orderBy("rank")
          .limit(1)
          .executeTakeFirst();
        firstRank = first?.rank ?? null;
      }

      for (let i = 0; i < slice.length; i++) {
        const lineNumber = processed + i + 2; // +1 cabeçalho, +1 base 1
        await sql.raw("savepoint import_row").execute(trx);
        try {
          const mapped = mapRow(slice[i]!, mapping);
          const custom = validateCustomFields(setup.defs, mapped.custom, { partial: true });
          const result = await upsertContact(trx, org, mapped, custom, options, imp.created_by!, importId, keys);
          if (result.kind === "created" && setup.leadTarget) {
            firstRank = rankForTop(firstRank);
            await trx
              .insertInto("leads")
              .values({
                organization_id: org,
                pipeline_id: setup.leadTarget.pipelineId,
                stage_id: setup.leadTarget.stageId,
                contact_id: result.id,
                title: mapped.name,
                rank: firstRank,
                owner_user_id: options.owner_user_id,
                source: "import",
                source_meta: JSON.stringify({ import_id: importId }),
                created_by: imp.created_by,
              })
              .execute();
          }
          counts[result.kind]++;
          for (const w of mapped.warnings) errors.push({ row: lineNumber, message: `aviso: ${w}` });
          await sql.raw("release savepoint import_row").execute(trx);
        } catch (e) {
          await sql.raw("rollback to savepoint import_row").execute(trx);
          counts.failed++;
          errors.push({ row: lineNumber, message: friendly(e) });
        }
      }

      processed += slice.length;
      errors = errors.slice(0, MAX_ERRORS_KEPT);
      await trx
        .updateTable("imports")
        .set({
          processed_rows: processed,
          created_count: counts.created,
          updated_count: counts.updated,
          skipped_count: counts.skipped,
          error_count: counts.failed,
          errors: JSON.stringify(errors),
        })
        .where("id", "=", importId)
        .where("organization_id", "=", org)
        .execute();
    });
  }

  await withOrg(ctx, (trx, org) =>
    trx
      .updateTable("imports")
      .set({ status: "done", finished_at: new Date(), source_text: null })
      .where("id", "=", importId)
      .where("organization_id", "=", org)
      .execute(),
  );
}

async function fail(orgId: string, importId: string, message: string) {
  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("imports")
      .set({ status: "failed", finished_at: new Date(), errors: JSON.stringify([{ row: 0, message }]), source_text: null })
      .where("id", "=", importId)
      .where("organization_id", "=", org)
      .execute(),
  );
}

function friendly(e: unknown): string {
  const err = e as { code?: string; constraint?: string; message?: string; details?: Array<{ message: string }> };
  if (err.details?.length) return err.details.map((d) => d.message).join("; ");
  if (err.code === "23505") return "duplicado de outro contato (telefone ou CPF)";
  if (err.code === "P0001" && err.message) return err.message;
  return (err.message ?? "erro desconhecido").slice(0, 200);
}

type UpsertResult = { kind: "created" | "updated" | "skipped"; id: string };

async function upsertContact(
  trx: Tx,
  org: string,
  row: MappedRow,
  custom: Record<string, unknown>,
  options: ReturnType<typeof importOptionsSchema.parse>,
  createdBy: string,
  importId: string,
  keys: PiiKeys | null,
): Promise<UpsertResult> {
  const cpfHash = row.cpf && keys ? blindIndex(keys, "cpf", row.cpf) : null;
  const tags = [...new Set([...row.tags, ...options.default_tags])];

  // Duplicado: mesmo telefone, CPF ou e-mail (nesta ordem de confiança).
  let existing = null as null | { id: string; email: string | null; birth_date: string | null; tags: string[]; custom_fields: unknown; cpf_hash: string | null };
  const base = trx
    .selectFrom("contacts")
    .select(["id", "email", "birth_date", "tags", "custom_fields", "cpf_hash"])
    .where("organization_id", "=", org)
    .where("merged_into", "is", null)
    .where("anonymized_at", "is", null);
  if (row.phone) existing = (await base.where("phone_e164", "=", row.phone).executeTakeFirst()) ?? null;
  if (!existing && cpfHash) existing = (await base.where("cpf_hash", "=", cpfHash).executeTakeFirst()) ?? null;
  if (!existing && row.email) existing = (await base.where("email", "=", row.email).executeTakeFirst()) ?? null;

  let contactId: string;
  let kind: UpsertResult["kind"];
  if (existing) {
    contactId = existing.id;
    if (options.on_duplicate === "skip") return { kind: "skipped", id: contactId };
    await trx
      .updateTable("contacts")
      .set({
        email: existing.email ?? row.email,
        birth_date: existing.birth_date ?? row.birth_date,
        tags: [...new Set([...existing.tags, ...tags])],
        custom_fields: JSON.stringify({ ...(existing.custom_fields as object), ...custom }),
        ...(row.cpf && keys && !existing.cpf_hash ? { cpf_enc: encryptPii(keys, row.cpf), cpf_hash: cpfHash } : {}),
      })
      .where("id", "=", contactId)
      .where("organization_id", "=", org)
      .execute();
    kind = "updated";
  } else {
    const inserted = await trx
      .insertInto("contacts")
      .values({
        organization_id: org,
        name: row.name,
        phone_e164: row.phone,
        email: row.email,
        birth_date: row.birth_date,
        cpf_enc: row.cpf && keys ? encryptPii(keys, row.cpf) : null,
        cpf_hash: cpfHash,
        tags,
        custom_fields: JSON.stringify(custom),
        owner_user_id: options.owner_user_id,
        source: "import",
        source_meta: JSON.stringify({ import_id: importId }),
        created_by: createdBy,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    contactId = inserted.id;
    kind = "created";
  }

  for (const phone of row.extra_phones) {
    if (phone === row.phone) continue;
    await trx
      .insertInto("contact_phones")
      .values({ organization_id: org, contact_id: contactId, phone_e164: phone, label: "importado" })
      .onConflict((oc) => oc.columns(["contact_id", "phone_e164"]).doNothing())
      .execute();
  }

  if (tags.length) {
    await trx
      .insertInto("tags")
      .values(tags.map((name) => ({ organization_id: org, name })))
      .onConflict((oc) => oc.columns(["organization_id", "name"]).doNothing())
      .execute();
  }

  if (row.company) {
    const company =
      (await trx
        .selectFrom("companies")
        .select("id")
        .where("organization_id", "=", org)
        .where(sql<boolean>`app.search_norm(name) = app.search_norm(${row.company})`)
        .executeTakeFirst()) ??
      (await trx
        .insertInto("companies")
        .values({ organization_id: org, name: row.company, created_by: createdBy })
        .returning("id")
        .executeTakeFirstOrThrow());
    await trx
      .insertInto("company_people")
      .values({ organization_id: org, company_id: company.id, contact_id: contactId })
      .onConflict((oc) => oc.columns(["company_id", "contact_id"]).doNothing())
      .execute();
  }

  return { kind, id: contactId };
}
