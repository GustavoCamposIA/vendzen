import Papa from "papaparse";
import { z } from "zod";
import { isValidCpf, normalizePhone, onlyDigits, parseDateOnly } from "./br";

/**
 * Importação de contatos por CSV/planilha. O arquivo é normalizado para CSV UTF-8
 * no upload (servidor) e processado no worker em lotes.
 */

export const IMPORT_MAX_BYTES = 15 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 100_000;

/** Destinos fixos; campos personalizados entram como "custom:<chave>". */
export const IMPORT_TARGETS = {
  ignore: "Ignorar coluna",
  name: "Nome",
  phone: "Telefone",
  extra_phone: "Telefone adicional",
  email: "E-mail",
  cpf: "CPF",
  birth_date: "Data de nascimento",
  tags: "Etiquetas (separadas por vírgula)",
  company: "Empresa (nome)",
} as const;
export type ImportTarget = keyof typeof IMPORT_TARGETS | `custom:${string}`;

/** Cabeçalho → destino provável, para pré-preencher o mapeamento. */
const GUESSES: Array<[RegExp, keyof typeof IMPORT_TARGETS]> = [
  [/^(nome( completo)?|name|cliente|paciente|contato)$/, "name"],
  [/(telefone|celular|whats|fone|phone|tel\b)/, "phone"],
  [/(e-?mail|email)/, "email"],
  [/^cpf$/, "cpf"],
  [/(nascimento|birth|aniversario|data de nasc)/, "birth_date"],
  [/(tags?|etiquetas?|marcadores?)/, "tags"],
  [/(empresa|company|organiza)/, "company"],
];

function norm(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function guessMapping(headers: string[], customKeys: Array<{ key: string; label: string }> = []): ImportTarget[] {
  const used = new Set<string>();
  return headers.map((h) => {
    const n = norm(h);
    const custom = customKeys.find((c) => norm(c.label) === n || c.key === n);
    if (custom && !used.has(`custom:${custom.key}`)) {
      used.add(`custom:${custom.key}`);
      return `custom:${custom.key}` as const;
    }
    for (const [re, target] of GUESSES) {
      if (re.test(n)) {
        const t = target === "phone" && used.has("phone") ? "extra_phone" : target;
        if (t !== "extra_phone" && used.has(t)) continue;
        used.add(t);
        return t;
      }
    }
    return "ignore";
  });
}

/** Decodifica bytes do arquivo: UTF-8 (com/sem BOM) ou Latin-1 (Excel brasileiro antigo). */
export function decodeText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const text = utf8.includes("�") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
  return text.replace(/^﻿/, "");
}

export type ParsedTable = { headers: string[]; rows: string[][] };

/** Lê CSV detectando o separador (vírgula, ponto e vírgula, tab). */
export function parseCsv(text: string): ParsedTable {
  const result = Papa.parse<string[]>(text, { skipEmptyLines: "greedy", delimitersToGuess: [",", ";", "\t", "|"] });
  const [headerRow, ...rows] = result.data;
  const headers = (headerRow ?? []).map((h, i) => String(h ?? "").trim() || `Coluna ${i + 1}`);
  return { headers, rows: rows.map((r) => headers.map((_, i) => String(r[i] ?? "").trim())) };
}

/** Tabela → CSV normalizado (vírgula, UTF-8) para guardar e processar no worker. */
export function toCsv(table: ParsedTable): string {
  return Papa.unparse([table.headers, ...table.rows]);
}

export const importOptionsSchema = z.object({
  /** Contato já existe (mesmo telefone/e-mail/CPF): pular ou completar campos vazios/atualizar. */
  on_duplicate: z.enum(["skip", "update"]).default("skip"),
  default_tags: z
    .preprocess((v) => (typeof v === "string" ? v.split(",") : v), z.array(z.string().trim().toLowerCase().max(40)))
    .transform((l) => [...new Set(l.filter(Boolean))])
    .default([]),
  owner_user_id: z.preprocess((v) => (v === "" ? null : v), z.guid().nullable()).default(null),
  /** Criar um lead por contato importado nesta etapa (opcional). */
  create_lead_stage_id: z.preprocess((v) => (v === "" ? null : v), z.guid().nullable()).default(null),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;

export const importMappingSchema = z
  .array(z.string().regex(/^(ignore|name|phone|extra_phone|email|cpf|birth_date|tags|company|custom:[a-z][a-z0-9_]{0,39})$/))
  .refine((m) => m.includes("name"), "Escolha a coluna do nome.")
  .refine((m) => m.includes("phone") || m.includes("email"), "Escolha a coluna de telefone ou de e-mail.")
  .refine((m) => {
    const fixed = m.filter((t) => t !== "ignore" && t !== "extra_phone");
    return new Set(fixed).size === fixed.length;
  }, "Cada campo só pode receber uma coluna.");

export type MappedRow = {
  name: string;
  phone: string | null;
  extra_phones: string[];
  email: string | null;
  cpf: string | null;
  birth_date: string | null;
  tags: string[];
  company: string | null;
  custom: Record<string, string>;
  /** Campos opcionais descartados por estarem inválidos (a linha ainda é importada). */
  warnings: string[];
};

/**
 * Aplica o mapeamento a uma linha. Lança Error (mensagem amigável) só quando a linha não
 * dá um contato: sem nome, ou sem telefone e e-mail válidos. Outros campos inválidos viram avisos.
 */
export function mapRow(row: string[], mapping: string[]): MappedRow {
  const out: MappedRow = {
    name: "",
    phone: null,
    extra_phones: [],
    email: null,
    cpf: null,
    birth_date: null,
    tags: [],
    company: null,
    custom: {},
    warnings: [],
  };
  const problems: string[] = [];
  mapping.forEach((target, i) => {
    const raw = (row[i] ?? "").trim();
    if (!raw || target === "ignore") return;
    switch (target) {
      case "name":
        out.name = raw.slice(0, 160);
        break;
      case "phone":
      case "extra_phone": {
        const p = normalizePhone(raw);
        if (!p) problems.push(`telefone inválido (${raw})`);
        else if (target === "phone") out.phone = p;
        else out.extra_phones.push(p);
        break;
      }
      case "email":
        if (z.email().safeParse(raw.toLowerCase()).success) out.email = raw.toLowerCase();
        else problems.push(`e-mail inválido (${raw})`);
        break;
      case "cpf":
        if (isValidCpf(raw)) out.cpf = onlyDigits(raw);
        else problems.push("CPF inválido");
        break;
      case "birth_date": {
        const d = parseDateOnly(raw);
        if (d) out.birth_date = d;
        else problems.push(`data inválida (${raw})`);
        break;
      }
      case "tags":
        out.tags = [...new Set(raw.split(/[,;]/).map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 30);
        break;
      case "company":
        out.company = raw.slice(0, 160);
        break;
      default:
        if (target.startsWith("custom:")) out.custom[target.slice(7)] = raw;
    }
  });
  const fatal: string[] = [];
  if (!out.name) fatal.push("sem nome");
  if (!out.phone && !out.email) fatal.push("sem telefone nem e-mail válido");
  if (fatal.length) throw new Error([...fatal, ...problems].join("; "));
  out.warnings = problems;
  return out;
}
