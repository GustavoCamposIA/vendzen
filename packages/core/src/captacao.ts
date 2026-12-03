import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Captação por webhook/formulário (Fase 5a, ADR 0022). Funções puras: ler o corpo
 * (JSON ou formulário), achar nome/telefone/e-mail/… pelo mapeamento da fonte ou por
 * heurística e montar o formulário HTML pronto.
 */

export const CAPTURE_MAX_BYTES = 64 * 1024;
/** Limites da URL pública: por fonte e por IP, por minuto. */
export const CAPTURE_RATE_PER_SOURCE = 120;
export const CAPTURE_RATE_PER_IP = 30;
/** Formulário enviado em menos que isso (desde que a página abriu) = robô. */
export const CAPTURE_MIN_FILL_MS = 2500;
export const CAPTURE_TOKEN_PREFIX = "cap_";

export const CAPTURE_TEMPLATES = {
  formulario_vendzen: "Formulário pronto do Vendzen",
  generico: "Genérico (Zapier, Make, n8n, código próprio)",
  elementor: "Elementor (WordPress)",
  typeform: "Typeform",
  rdstation: "RD Station (webhook de conversão)",
} as const;
export type CaptureTemplate = keyof typeof CAPTURE_TEMPLATES;

export const CAPTURE_STATUS_LABELS = {
  recebido: "Recebido",
  processado: "Processado",
  ignorado: "Ignorado",
  erro: "Erro",
} as const;

/** Campos do Vendzen que uma fonte preenche. `custom.<chave>` = campo personalizado do contato. */
export const CAPTURE_FIELDS = {
  name: "Nome",
  phone: "Telefone / WhatsApp",
  email: "E-mail",
  company: "Empresa",
  value: "Valor do negócio",
  note: "Mensagem / observação",
  tags: "Tags (separadas por vírgula)",
  utm_source: "utm_source",
  utm_medium: "utm_medium",
  utm_campaign: "utm_campaign",
  utm_term: "utm_term",
  utm_content: "utm_content",
  page_url: "Página de origem",
} as const;
export type CaptureField = keyof typeof CAPTURE_FIELDS;

export type CapturedLead = {
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  value: string | null;
  note: string | null;
  tags: string[];
  utm: Partial<Record<"utm_source" | "utm_medium" | "utm_campaign" | "utm_term" | "utm_content", string>>;
  page_url: string | null;
  custom: Record<string, string>;
};

/** Caminhos prontos por modelo (o mapeamento da fonte sobrescreve). */
export const TEMPLATE_MAPPINGS: Record<CaptureTemplate, Partial<Record<CaptureField, string>>> = {
  formulario_vendzen: { name: "nome", phone: "telefone", email: "email", note: "mensagem", page_url: "_pagina" },
  generico: {},
  elementor: { name: "fields.name.value", phone: "fields.phone.value", email: "fields.email.value", note: "fields.message.value" },
  typeform: {},
  rdstation: {
    name: "leads[0].name",
    email: "leads[0].email",
    phone: "leads[0].mobile_phone",
    company: "leads[0].company",
    utm_source: "leads[0].first_conversion.conversion_origin.source",
    utm_campaign: "leads[0].first_conversion.conversion_origin.campaign",
  },
};

const HEURISTICS: Record<Exclude<CaptureField, "tags">, string[]> = {
  name: ["name", "nome", "full_name", "fullname", "nome_completo", "your-name", "first_name", "primeiro_nome"],
  phone: ["phone", "telefone", "celular", "whatsapp", "mobile_phone", "personal_phone", "phone_number", "fone", "tel", "your-phone"],
  email: ["email", "e-mail", "e_mail", "mail", "your-email"],
  company: ["company", "empresa", "company_name", "organizacao"],
  value: ["value", "valor", "amount", "orcamento", "budget"],
  note: ["message", "mensagem", "note", "observacao", "observacoes", "comments", "comentario", "your-message", "duvida"],
  utm_source: ["utm_source"],
  utm_medium: ["utm_medium"],
  utm_campaign: ["utm_campaign"],
  utm_term: ["utm_term"],
  utm_content: ["utm_content"],
  page_url: ["page_url", "pagina", "_pagina", "url", "referrer", "page"],
};
const TAG_KEYS = ["tags", "tag", "etiquetas"];

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/**
 * Corpo `application/x-www-form-urlencoded` → objeto. Colchetes viram objetos e listas
 * (`fields[name][value]=Ana` → `{ fields: { name: { value: "Ana" } } }`); chave repetida vira lista.
 */
export function parseFormBody(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of new URLSearchParams(text)) {
    const parts = rawKey.replace(/\]/g, "").split("[").filter((p, i) => p !== "" || i === 0);
    let node: Record<string, unknown> = out;
    for (let i = 0; i < parts.length; i++) {
      const key = parts[i]!;
      if (i === parts.length - 1) {
        const prev = node[key];
        node[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : typeof prev === "string" ? [prev, value] : value;
      } else {
        const next = node[key];
        node[key] = next && typeof next === "object" && !Array.isArray(next) ? next : {};
        node = node[key] as Record<string, unknown>;
      }
    }
  }
  return out;
}

/** Folhas do payload com o caminho (`a.b[0].c`), até 500 folhas e 8 níveis. */
export function flattenPayload(input: unknown, max = 500): { path: string; value: string }[] {
  const out: { path: string; value: string }[] = [];
  const walk = (v: unknown, path: string, depth: number) => {
    if (out.length >= max || depth > 8 || v == null) return;
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
    } else if (typeof v === "object") {
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) walk(item, path ? `${path}.${k}` : k, depth + 1);
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const s = String(v).trim();
      if (s) out.push({ path, value: s.slice(0, 2000) });
    }
  };
  walk(input, "", 0);
  return out;
}

/** Valor por caminho (`leads[0].name`, `fields.email.value`). */
export function getByPath(input: unknown, path: string): unknown {
  const parts = path.match(/[^.[\]]+/g) ?? [];
  let node: unknown = input;
  for (const part of parts) {
    if (node == null || typeof node !== "object") return undefined;
    node = Array.isArray(node) ? node[Number(part)] : (node as Record<string, unknown>)[part];
  }
  return node;
}

function asText(v: unknown): string | null {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(", ") || null;
  if (typeof v === "object") return null;
  const s = String(v).trim();
  return s ? s.slice(0, 2000) : null;
}

/** Último trecho "útil" do caminho: em `fields.email.value`, o nome do campo é `email`. */
function keyOf(path: string): string {
  const parts = path.match(/[^.[\]]+/g) ?? [];
  const generic = new Set(["value", "raw_value", "text", "answer", "resposta"]);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    if (/^\d+$/.test(p) || generic.has(p.toLowerCase())) continue;
    return norm(p);
  }
  return "";
}

/** Typeform: respostas por tipo (`email`, `phone_number`) e pelo título/ref do campo. */
function typeformHints(body: unknown): Partial<Record<CaptureField, string>> {
  const answers = getByPath(body, "form_response.answers");
  if (!Array.isArray(answers)) return {};
  const fields = getByPath(body, "form_response.definition.fields");
  const titles = new Map<string, string>(
    Array.isArray(fields) ? fields.map((f: { id?: string; title?: string }) => [String(f.id), norm(String(f.title ?? ""))]) : [],
  );
  const out: Partial<Record<CaptureField, string>> = {};
  for (const a of answers as Record<string, unknown>[]) {
    const field = (a.field ?? {}) as { id?: string; ref?: string };
    const label = `${norm(String(field.ref ?? ""))} ${titles.get(String(field.id)) ?? ""}`;
    const value = asText(a.email ?? a.phone_number ?? a.text ?? a.number ?? (a.choice as { label?: string } | undefined)?.label);
    if (!value) continue;
    if (a.type === "email") out.email ??= value;
    else if (a.type === "phone_number") out.phone ??= value;
    else if (/nome|name/.test(label)) out.name ??= value;
    else if (/empresa|company/.test(label)) out.company ??= value;
  }
  return out;
}

/**
 * Extrai o lead do corpo: caminhos do mapeamento da fonte → caminhos do modelo →
 * heurística pelos nomes das chaves (nome, telefone, e-mail, utm_*…).
 */
export function extractCapture(body: unknown, mapping: Record<string, string> = {}, template: CaptureTemplate = "generico"): CapturedLead {
  const paths: Record<string, string> = { ...TEMPLATE_MAPPINGS[template], ...mapping };
  const direct: Partial<Record<string, string>> = template === "typeform" ? typeformHints(body) : {};
  for (const [field, path] of Object.entries(paths)) {
    if (!path) continue;
    const v = asText(getByPath(body, path));
    if (v) direct[field] = v;
  }

  const leaves = flattenPayload(body);
  const byKey = new Map<string, string>();
  for (const leaf of leaves) {
    const k = keyOf(leaf.path);
    if (k && !byKey.has(k)) byKey.set(k, leaf.value);
  }
  const pick = (field: Exclude<CaptureField, "tags">): string | null => {
    if (direct[field]) return direct[field]!;
    for (const key of HEURISTICS[field]) {
      const v = byKey.get(key);
      if (v) return v;
    }
    return null;
  };

  // Nome em duas partes (first_name + last_name).
  let name = pick("name");
  const last = byKey.get("last_name") ?? byKey.get("sobrenome");
  if (name && last && !name.includes(last)) name = `${name} ${last}`;

  const tagsRaw = direct.tags ?? TAG_KEYS.map((k) => byKey.get(k)).find(Boolean) ?? "";
  const tags = [...new Set(tagsRaw.split(/[,;]/).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 10);

  const custom: Record<string, string> = {};
  for (const [field, path] of Object.entries(mapping)) {
    if (!field.startsWith("custom.") || !path) continue;
    const v = asText(getByPath(body, path));
    if (v) custom[field.slice(7)] = v;
  }

  const utm: CapturedLead["utm"] = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const) {
    const v = pick(k);
    if (v) utm[k] = v.slice(0, 200);
  }

  return {
    name: name?.slice(0, 160) ?? null,
    phone: pick("phone")?.slice(0, 40) ?? null,
    email: pick("email")?.toLowerCase().slice(0, 254) ?? null,
    company: pick("company")?.slice(0, 160) ?? null,
    value: pick("value")?.slice(0, 40) ?? null,
    note: pick("note")?.slice(0, 4000) ?? null,
    tags,
    utm,
    page_url: pick("page_url")?.slice(0, 500) ?? null,
    custom,
  };
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Robô: campo isca preenchido ou formulário enviado rápido demais. */
export function isSpamSubmission(body: unknown, receivedAt: Date): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b._hp === "string" && b._hp.trim()) return "Campo isca preenchido (robô).";
  const started = Number(b._t);
  if (Number.isFinite(started) && started > 0 && receivedAt.getTime() - started < CAPTURE_MIN_FILL_MS) {
    return "Formulário enviado rápido demais (robô).";
  }
  return null;
}

/** Tira os campos internos do formulário (isca, tempo, consentimento) antes de guardar. */
export function stripFormMeta(body: Record<string, unknown>): Record<string, unknown> {
  const { _hp, _t, ...rest } = body;
  void _hp;
  void _t;
  return rest;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Formulário HTML pronto para colar no site (campo isca, tempo de preenchimento e consentimento). */
export function captureFormHtml(url: string, consentText: string): string {
  const consent = consentText.trim()
    ? `\n  <label style="display:flex;gap:.5rem;align-items:flex-start"><input type="checkbox" name="consentimento" value="sim" required> <span>${escapeHtml(consentText.trim())}</span></label>`
    : "";
  return `<form action="${escapeHtml(url)}" method="post" accept-charset="UTF-8" style="display:grid;gap:.75rem;max-width:28rem">
  <label>Nome <input name="nome" required maxlength="160" autocomplete="name"></label>
  <label>WhatsApp <input name="telefone" type="tel" required maxlength="40" autocomplete="tel" placeholder="(11) 99999-9999"></label>
  <label>E-mail <input name="email" type="email" maxlength="254" autocomplete="email"></label>
  <label>Mensagem <textarea name="mensagem" maxlength="2000" rows="3"></textarea></label>${consent}
  <input type="text" name="_hp" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">
  <input type="hidden" name="_t">
  <input type="hidden" name="_pagina">
  <button type="submit">Enviar</button>
</form>
<script>
  (function (f) {
    f.elements._t.value = Date.now();
    f.elements._pagina.value = location.href;
    ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"].forEach(function (k) {
      var v = new URLSearchParams(location.search).get(k);
      if (v) { var i = document.createElement("input"); i.type = "hidden"; i.name = k; i.value = v; f.appendChild(i); }
    });
  })(document.currentScript.previousElementSibling);
</script>`;
}

// ---------------------------------------------------------------------------
// Esquemas (tela e API)
// ---------------------------------------------------------------------------

const mappingSchema = z
  .record(z.string().regex(/^(name|phone|email|company|value|note|tags|utm_source|utm_medium|utm_campaign|utm_term|utm_content|page_url|custom\.[a-z][a-z0-9_]{0,39})$/, "Campo de destino inválido."), z.string().trim().max(200))
  .transform((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v)))
  .refine((m) => Object.keys(m).length <= 40, "Mapeamento grande demais.");

const tagListSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((t) => [...new Set(t)]);

const templateEnum = z.enum(Object.keys(CAPTURE_TEMPLATES) as [CaptureTemplate, ...CaptureTemplate[]]);

const sourceBase = {
  name: z.string().trim().min(1, "Dê um nome à fonte.").max(80),
  kind: z.enum(["formulario", "webhook"]).default("webhook"),
  template: templateEnum.default("generico"),
  mapping: mappingSchema.default({}),
  pipeline_id: uuidSchema,
  stage_id: uuidSchema,
  lead_mode: z.enum(["reaproveitar_aberto", "sempre_novo"]).default("reaproveitar_aberto"),
  owner_mode: z.enum(["nenhum", "fixo", "rodizio"]).default("nenhum"),
  owner_user_id: uuidSchema.nullish(),
  owner_pool: z.array(uuidSchema).max(50).default([]),
  tags: tagListSchema.default([]),
  legal_basis: z.enum(["consentimento", "legitimo_interesse"]).default("consentimento"),
  consent_text: z.string().trim().max(1000).default(""),
  active: z.boolean().default(true),
  require_hmac: z.boolean().default(false),
};

const ownerRefine = (v: { owner_mode?: string; owner_user_id?: string | null; owner_pool?: string[] }, ctx: z.RefinementCtx) => {
  if (v.owner_mode === "fixo" && !v.owner_user_id) ctx.addIssue({ code: "custom", path: ["owner_user_id"], message: "Escolha o responsável." });
  if (v.owner_mode === "rodizio" && !v.owner_pool?.length) ctx.addIssue({ code: "custom", path: ["owner_pool"], message: "Escolha quem entra no rodízio." });
};

export const webhookSourceCreateSchema = z.object(sourceBase).superRefine(ownerRefine);
export const webhookSourceUpdateSchema = z
  .object({
    name: sourceBase.name.optional(),
    kind: z.enum(["formulario", "webhook"]).optional(),
    template: templateEnum.optional(),
    mapping: mappingSchema.optional(),
    pipeline_id: uuidSchema.optional(),
    stage_id: uuidSchema.optional(),
    lead_mode: z.enum(["reaproveitar_aberto", "sempre_novo"]).optional(),
    owner_mode: z.enum(["nenhum", "fixo", "rodizio"]).optional(),
    owner_user_id: uuidSchema.nullish(),
    owner_pool: z.array(uuidSchema).max(50).optional(),
    tags: tagListSchema.optional(),
    legal_basis: z.enum(["consentimento", "legitimo_interesse"]).optional(),
    consent_text: z.string().trim().max(1000).optional(),
    active: z.boolean().optional(),
    require_hmac: z.boolean().optional(),
  })
  .superRefine(ownerRefine);
export type WebhookSourceInput = z.infer<typeof webhookSourceCreateSchema>;
