import { AppError } from "./errors";
import { parseDateOnly } from "./br";

export const CUSTOM_FIELD_TYPES = ["text", "number", "date", "boolean", "select", "multiselect", "url"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: "Texto",
  number: "Número",
  date: "Data",
  boolean: "Sim/não",
  select: "Lista (uma opção)",
  multiselect: "Lista (várias opções)",
  url: "Link",
};

export type CustomFieldDefLike = {
  key: string;
  label: string;
  type: CustomFieldType;
  options: unknown;
  required: boolean;
  archived_at?: unknown;
};

function optionsOf(def: CustomFieldDefLike): string[] {
  return Array.isArray(def.options) ? def.options.map(String) : [];
}

function coerce(def: CustomFieldDefLike, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === "") return null;
  switch (def.type) {
    case "text": {
      const s = String(raw).trim();
      if (s.length > 1000) throw new Error("máximo de 1000 caracteres");
      return s || null;
    }
    case "number": {
      const n = typeof raw === "number" ? raw : Number(String(raw).replace(/\./g, "").replace(",", "."));
      if (!Number.isFinite(n)) throw new Error("número inválido");
      return n;
    }
    case "date": {
      const d = parseDateOnly(String(raw));
      if (!d) throw new Error("data inválida");
      return d;
    }
    case "boolean": {
      if (typeof raw === "boolean") return raw;
      const s = String(raw).trim().toLowerCase();
      if (["true", "sim", "s", "1", "on", "yes"].includes(s)) return true;
      if (["false", "não", "nao", "n", "0", "off", "no"].includes(s)) return false;
      throw new Error("use sim ou não");
    }
    case "select": {
      const s = String(raw).trim();
      const match = optionsOf(def).find((o) => o.toLowerCase() === s.toLowerCase());
      if (!match) throw new Error(`opção inválida (${optionsOf(def).join(", ")})`);
      return match;
    }
    case "multiselect": {
      const list = Array.isArray(raw) ? raw.map(String) : String(raw).split(/[;,]/);
      const opts = optionsOf(def);
      const out: string[] = [];
      for (const item of list.map((s) => s.trim()).filter(Boolean)) {
        const match = opts.find((o) => o.toLowerCase() === item.toLowerCase());
        if (!match) throw new Error(`opção inválida: ${item}`);
        if (!out.includes(match)) out.push(match);
      }
      return out.length ? out : null;
    }
    case "url": {
      const s = String(raw).trim();
      try {
        const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
        if (!["http:", "https:"].includes(u.protocol)) throw new Error();
        return u.toString();
      } catch {
        throw new Error("link inválido");
      }
    }
  }
}

/**
 * Valida e normaliza `custom_fields` contra as definições da organização.
 * Chaves desconhecidas são descartadas. `partial` = atualização (só valida o que veio).
 * Lança AppError("validation_failed") com detalhes por campo.
 */
export function validateCustomFields(
  defs: CustomFieldDefLike[],
  input: unknown,
  { partial = false, current = {} as Record<string, unknown> } = {},
): Record<string, unknown> {
  const data = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = partial ? { ...current } : {};
  const details: Array<{ path: string; message: string }> = [];
  for (const def of defs) {
    if (def.archived_at) {
      if (def.key in current) out[def.key] = current[def.key];
      continue;
    }
    if (partial && !(def.key in data)) continue;
    try {
      const value = coerce(def, data[def.key]);
      if (value === null) {
        if (def.required && !partial) throw new Error("obrigatório");
        delete out[def.key];
      } else {
        out[def.key] = value;
      }
    } catch (e) {
      details.push({ path: `custom_fields.${def.key}`, message: `${def.label}: ${(e as Error).message}` });
    }
  }
  if (details.length) throw new AppError("validation_failed", "Campos personalizados inválidos.", details);
  return out;
}

/** "Data de retorno" → "data_de_retorno" (chave de campo personalizado). */
export function fieldKeyFromLabel(label: string): string {
  const k = label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `campo_${k}`.slice(0, 40);
}
