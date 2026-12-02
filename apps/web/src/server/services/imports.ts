import "server-only";
import { readSheet } from "read-excel-file/node";
import {
  AppError,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  decodeText,
  guessMapping,
  importMappingSchema,
  importOptionsSchema,
  parseCsv,
  toCsv,
  uuidSchema,
  type ParsedTable,
} from "@leadify/core";
import { assertCan, db, type RequestCtx } from "../context";
import { asOrg, customFieldDefs, notFound, pg } from "./crm-common";

/**
 * Importação de contatos: upload (CSV/XLSX normalizado para CSV) → mapeamento de colunas
 * → fila (o worker processa em lotes). O conteúdo do arquivo nunca volta para o navegador.
 */

const PREVIEW_ROWS = 5;

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) {
    const d = String(v.getUTCDate()).padStart(2, "0");
    const m = String(v.getUTCMonth() + 1).padStart(2, "0");
    return `${d}/${m}/${v.getUTCFullYear()}`;
  }
  return String(v).trim();
}

async function parseUpload(file: File): Promise<ParsedTable> {
  const name = file.name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (name.endsWith(".xlsx")) {
    let data: unknown[][];
    try {
      data = (await readSheet(Buffer.from(bytes))) as unknown[][];
    } catch {
      throw new AppError("validation_failed", "Não conseguimos ler a planilha. Salve como .xlsx ou .csv e tente de novo.");
    }
    const [head = [], ...rows] = data.filter((r) => r.some((c) => cellText(c) !== ""));
    const headers = head.map((h, i) => cellText(h) || `Coluna ${i + 1}`);
    return { headers, rows: rows.map((r) => headers.map((_, i) => cellText(r[i]))) };
  }
  if (name.endsWith(".csv") || name.endsWith(".txt") || file.type === "text/csv") {
    return parseCsv(decodeText(bytes));
  }
  throw new AppError("validation_failed", "Formato não suportado. Envie um arquivo .csv ou .xlsx.");
}

export async function createImport(ctx: RequestCtx, file: File) {
  assertCan(ctx, "contacts.import");
  if (!(file instanceof File) || file.size === 0) throw new AppError("validation_failed", "Escolha um arquivo.");
  if (file.size > IMPORT_MAX_BYTES) throw new AppError("validation_failed", "Arquivo maior que 15 MB. Divida em partes.");
  const table = await parseUpload(file);
  if (!table.headers.length || !table.rows.length) throw new AppError("validation_failed", "O arquivo está vazio ou sem linhas de dados.");
  if (table.rows.length > IMPORT_MAX_ROWS) {
    throw new AppError("validation_failed", `Máximo de ${IMPORT_MAX_ROWS.toLocaleString("pt-BR")} linhas por importação.`);
  }
  return pg(
    db(ctx, async (trx) => {
      const defs = await customFieldDefs(trx, ctx.orgId, "contact");
      const mapping = guessMapping(
        table.headers,
        defs.filter((d) => !d.archived_at).map((d) => ({ key: d.key, label: d.label })),
      );
      const row = await trx
        .insertInto("imports")
        .values({
          organization_id: ctx.orgId,
          file_name: file.name.slice(0, 200),
          file_size: file.size,
          source_text: toCsv(table),
          headers: table.headers,
          preview: JSON.stringify(table.rows.slice(0, PREVIEW_ROWS)),
          total_rows: table.rows.length,
          created_by: ctx.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      // Pré-preenche o mapeamento sugerido (ainda em "mapping").
      await trx.updateTable("imports").set({ mapping: JSON.stringify(mapping) }).where("id", "=", row.id).execute();
      return row;
    }),
  );
}

const IMPORT_COLUMNS = [
  "i.id",
  "i.file_name",
  "i.file_size",
  "i.headers",
  "i.preview",
  "i.mapping",
  "i.options",
  "i.status",
  "i.total_rows",
  "i.processed_rows",
  "i.created_count",
  "i.updated_count",
  "i.skipped_count",
  "i.error_count",
  "i.errors",
  "i.started_at",
  "i.finished_at",
  "i.created_at",
] as const;

export async function listImports(ctx: RequestCtx) {
  assertCan(ctx, "contacts.import");
  return db(ctx, (trx) =>
    trx
      .selectFrom("imports as i")
      .leftJoin("profiles as p", "p.id", "i.created_by")
      .select([...IMPORT_COLUMNS, "p.full_name as created_by_name"])
      .where("i.organization_id", "=", ctx.orgId)
      .orderBy("i.created_at", "desc")
      .limit(20)
      .execute(),
  );
}

export async function getImport(ctx: RequestCtx, importId: string) {
  assertCan(ctx, "contacts.import");
  const id = uuidSchema.parse(importId);
  const row = await db(ctx, (trx) =>
    trx
      .selectFrom("imports as i")
      .select(IMPORT_COLUMNS)
      .where("i.organization_id", "=", ctx.orgId)
      .where("i.id", "=", id)
      .executeTakeFirst(),
  );
  if (!row) notFound("Importação");
  return {
    ...row,
    preview: (row.preview as string[][]) ?? [],
    mapping: (row.mapping as string[]) ?? [],
    errors: (row.errors as Array<{ row: number; message: string }>) ?? [],
  };
}

/** Confirma o mapeamento e as opções e põe na fila do worker. */
export async function queueImport(ctx: RequestCtx, importId: string, input: { mapping: unknown; options: unknown }) {
  assertCan(ctx, "contacts.import");
  const id = uuidSchema.parse(importId);
  const imp = await getImport(ctx, id);
  if (imp.status !== "mapping") throw new AppError("conflict", "Esta importação já foi enviada.");
  const mapping = importMappingSchema.parse(input.mapping);
  if (mapping.length !== imp.headers.length) throw new AppError("validation_failed", "Mapeamento incompleto.");
  const options = importOptionsSchema.parse(input.options ?? {});
  if (options.owner_user_id && options.owner_user_id !== ctx.userId) assertCan(ctx, "leads.assign");
  await pg(
    db(ctx, async (trx) => {
      const custom = new Set((await customFieldDefs(trx, ctx.orgId, "contact")).filter((d) => !d.archived_at).map((d) => `custom:${d.key}`));
      const unknown = mapping.find((m) => m.startsWith("custom:") && !custom.has(m));
      if (unknown) throw new AppError("validation_failed", "Campo personalizado inexistente no mapeamento.");
      await trx
        .updateTable("imports")
        .set({ mapping: JSON.stringify(mapping), options: JSON.stringify(options), status: "queued" })
        .where("organization_id", "=", ctx.orgId)
        .where("id", "=", id)
        .execute();
    }),
  );
}

export async function cancelImport(ctx: RequestCtx, importId: string) {
  assertCan(ctx, "contacts.import");
  const id = uuidSchema.parse(importId);
  const row = await db(ctx, (trx) =>
    trx
      .updateTable("imports")
      .set({ status: "canceled" })
      .where("organization_id", "=", ctx.orgId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst(),
  );
  if (!row) throw new AppError("conflict", "Só dá para cancelar antes de enviar para a fila.");
  // O arquivo tem dados pessoais: some junto com o cancelamento (LGPD).
  await asOrg(ctx, (trx, org) =>
    trx.updateTable("imports").set({ source_text: null }).where("organization_id", "=", org).where("id", "=", id).execute(),
  );
}
