import { z } from "zod";
import { isValidCnpj, isValidCpf, normalizePhone, onlyDigits, parseDateOnly } from "./br";
import { CUSTOM_FIELD_TYPES } from "./custom-fields";
import { RECURRENCE_PATTERN } from "./recurrence";
import { uuidSchema } from "./schemas";

// ----------------------------------------------------------------------------
// Peças reutilizáveis
// ----------------------------------------------------------------------------

const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const phoneSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .nullable()
    .transform((v, ctx) => {
      if (v === null) return null;
      const n = normalizePhone(v);
      if (!n) {
        ctx.addIssue({ code: "custom", message: "Telefone inválido." });
        return z.NEVER;
      }
      return n;
    }),
);

export const optionalEmailSchema = z.preprocess(
  emptyToNull,
  z.email("E-mail inválido.").trim().toLowerCase().max(254).nullable(),
);

export const cpfSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .nullable()
    .transform((v, ctx) => {
      if (v === null) return null;
      if (!isValidCpf(v)) {
        ctx.addIssue({ code: "custom", message: "CPF inválido." });
        return z.NEVER;
      }
      return onlyDigits(v);
    }),
);

export const cnpjSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .nullable()
    .transform((v, ctx) => {
      if (v === null) return null;
      if (!isValidCnpj(v)) {
        ctx.addIssue({ code: "custom", message: "CNPJ inválido." });
        return z.NEVER;
      }
      return onlyDigits(v);
    }),
);

export const dateOnlySchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .nullable()
    .transform((v, ctx) => {
      if (v === null) return null;
      const d = parseDateOnly(v);
      if (!d) {
        ctx.addIssue({ code: "custom", message: "Data inválida." });
        return z.NEVER;
      }
      return d;
    }),
);

export const tagListSchema = z.preprocess(
  (v) => (typeof v === "string" ? v.split(",") : v),
  z
    .array(z.string().trim().toLowerCase().max(40))
    .max(30, "Máximo de 30 etiquetas.")
    .transform((list) => [...new Set(list.filter(Boolean))]),
);

const nullableUuid = z.preprocess(emptyToNull, uuidSchema.nullable());
const centsSchema = z.coerce.number().int("Use centavos (inteiro).").min(0).max(1e15);
export const colorSchema = z.enum(["gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"]);
export const COLORS = colorSchema.options;
export const COLOR_LABELS: Record<(typeof COLORS)[number], string> = {
  gray: "Cinza",
  red: "Vermelho",
  orange: "Laranja",
  amber: "Âmbar",
  green: "Verde",
  teal: "Turquesa",
  blue: "Azul",
  violet: "Violeta",
  pink: "Rosa",
};

// ----------------------------------------------------------------------------
// Contatos e empresas
// ----------------------------------------------------------------------------

export const contactInputSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome.").max(160),
  phone: phoneSchema.optional(),
  email: optionalEmailSchema.optional(),
  cpf: cpfSchema.optional(),
  birth_date: dateOnlySchema.optional(),
  tags: tagListSchema.optional(),
  owner_user_id: nullableUuid.optional(),
  custom_fields: z.record(z.string(), z.unknown()).optional(),
  force_human: z.boolean().optional(),
});
export const createContactSchema = contactInputSchema;
export const updateContactSchema = contactInputSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const contactFiltersSchema = z.object({
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(40).optional(),
  owner: z.union([z.literal("me"), z.literal("none"), uuidSchema]).optional(),
  blocked: z.stringbool().optional(), // "false" precisa virar false (coerce.boolean daria true)
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

export const blockContactSchema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(200).optional(),
});

export const companyInputSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome.").max(160),
  legal_name: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()).optional(),
  cnpj: cnpjSchema.optional(),
  email: optionalEmailSchema.optional(),
  phone: phoneSchema.optional(),
  website: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()).optional(),
  tags: tagListSchema.optional(),
  owner_user_id: nullableUuid.optional(),
  custom_fields: z.record(z.string(), z.unknown()).optional(),
});
export const createCompanySchema = companyInputSchema;
export const updateCompanySchema = companyInputSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const linkCompanyPersonSchema = z.object({
  contact_id: uuidSchema,
  role_title: z.string().trim().max(80).default(""),
  is_primary: z.boolean().default(false),
});

// ----------------------------------------------------------------------------
// Leads
// ----------------------------------------------------------------------------

/** Contato novo criado junto com o lead (quando não vem contact_id). */
const inlineContactSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome do contato.").max(160),
  phone: phoneSchema.optional(),
  email: optionalEmailSchema.optional(),
});

export const createLeadSchema = z
  .object({
    pipeline_id: uuidSchema,
    stage_id: uuidSchema.optional(),
    title: z.string().trim().min(1, "Informe um título.").max(160),
    contact_id: nullableUuid.optional(),
    contact: inlineContactSchema.optional(),
    company_id: nullableUuid.optional(),
    value_cents: centsSchema.default(0),
    currency: z.string().trim().toUpperCase().length(3).optional(),
    recurring_cents: z.preprocess(emptyToNull, centsSchema.nullable()).optional(),
    recurring_interval: z.preprocess(emptyToNull, z.enum(["month", "year"]).nullable()).optional(),
    owner_user_id: nullableUuid.optional(),
    expected_close_at: dateOnlySchema.optional(),
    tags: tagListSchema.optional(),
    custom_fields: z.record(z.string(), z.unknown()).optional(),
    source: z.string().trim().max(60).optional(),
  })
  .refine((v) => v.contact_id || v.contact, { message: "Escolha um contato ou informe um novo.", path: ["contact_id"] })
  .refine((v) => (v.recurring_cents == null) === (v.recurring_interval == null), {
    message: "Informe valor e periodicidade da recorrência.",
    path: ["recurring_interval"],
  });

export const updateLeadSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    company_id: nullableUuid,
    value_cents: centsSchema,
    recurring_cents: z.preprocess(emptyToNull, centsSchema.nullable()),
    recurring_interval: z.preprocess(emptyToNull, z.enum(["month", "year"]).nullable()),
    owner_user_id: nullableUuid,
    expected_close_at: dateOnlySchema,
    tags: tagListSchema,
    custom_fields: z.record(z.string(), z.unknown()),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

/** Mover no kanban: etapa de destino + vizinhos (acima/abaixo). Perda exige motivo. */
export const moveLeadSchema = z.object({
  stage_id: uuidSchema,
  prev_id: nullableUuid.optional(),
  next_id: nullableUuid.optional(),
  lost_reason_id: nullableUuid.optional(),
  lost_reason_note: z.preprocess(emptyToNull, z.string().trim().max(500).nullable()).optional(),
});

export const leadFiltersSchema = z.object({
  pipeline: z.string().trim().max(60).optional(),
  q: z.string().trim().max(100).optional(),
  owner: z.union([z.literal("me"), z.literal("none"), uuidSchema]).optional(),
  tag: z.string().trim().max(40).optional(),
  status: z.enum(["open", "won", "lost", "all"]).default("all"),
  contact_id: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

export const noteSchema = z.object({ body: z.string().trim().min(1, "Escreva a nota.").max(10000) });

// ----------------------------------------------------------------------------
// Tarefas
// ----------------------------------------------------------------------------

export const taskPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);
export const TASK_PRIORITY_LABELS: Record<z.infer<typeof taskPrioritySchema>, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};

const dueAtSchema = z.preprocess(
  emptyToNull,
  z.iso.datetime({ offset: true, message: "Data/hora inválida." }).nullable(),
);
const recurrenceSchema = z.preprocess(
  emptyToNull,
  z.string().regex(RECURRENCE_PATTERN, "Recorrência inválida.").nullable(),
);

export const createTaskSchema = z.object({
  title: z.string().trim().min(1, "Informe o título.").max(160),
  description: z.string().trim().max(4000).default(""),
  due_at: dueAtSchema.optional(),
  priority: taskPrioritySchema.default("normal"),
  lead_id: nullableUuid.optional(),
  contact_id: nullableUuid.optional(),
  assignee_user_id: nullableUuid.optional(),
  recurrence: recurrenceSchema.optional(),
});

export const updateTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4000),
    due_at: dueAtSchema,
    priority: taskPrioritySchema,
    status: z.enum(["open", "done", "canceled"]),
    assignee_user_id: nullableUuid,
    recurrence: recurrenceSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para atualizar.");

export const taskFiltersSchema = z.object({
  scope: z.enum(["mine", "all", "unassigned"]).default("mine"),
  status: z.enum(["open", "done", "all"]).default("open"),
  lead_id: uuidSchema.optional(),
  contact_id: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

// ----------------------------------------------------------------------------
// Funis e configurações
// ----------------------------------------------------------------------------

export const vocabularySchema = z.object({
  lead_singular: z.string().trim().min(1).max(30).default("Lead"),
  lead_plural: z.string().trim().min(1).max(30).default("Leads"),
  won: z.string().trim().min(1).max(30).default("Ganho"),
  lost: z.string().trim().min(1).max(30).default("Perdido"),
});
export type Vocabulary = z.infer<typeof vocabularySchema>;

export const DEFAULT_VOCABULARY: Vocabulary = { lead_singular: "Lead", lead_plural: "Leads", won: "Ganho", lost: "Perdido" };

export function vocabularyOf(raw: unknown): Vocabulary {
  const parsed = vocabularySchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : DEFAULT_VOCABULARY;
}

export const pipelineInputSchema = z.object({
  name: z.string().trim().min(1, "Informe o nome.").max(80),
  vocabulary: vocabularySchema.optional(),
  is_default: z.boolean().optional(),
});

export const stageInputSchema = z
  .object({
    name: z.string().trim().min(1, "Informe o nome.").max(60),
    color: colorSchema.default("gray"),
    win_probability: z.coerce.number().int().min(0).max(100).default(0),
    expected_days: z.preprocess(emptyToNull, z.coerce.number().int().min(1).max(3650).nullable()).optional(),
    is_won: z.boolean().default(false),
    is_lost: z.boolean().default(false),
    requires_human: z.boolean().default(false),
  })
  .refine((v) => !(v.is_won && v.is_lost), { message: "Uma etapa não pode ser de ganho e de perda.", path: ["is_lost"] });

export const reorderSchema = z.object({ ids: z.array(uuidSchema).min(1).max(100) });

export const lossReasonInputSchema = z.object({
  name: z.string().trim().min(1, "Informe o motivo.").max(80),
  pipeline_id: nullableUuid.optional(),
});

export const stageTaskPlanInputSchema = z.object({
  stage_id: uuidSchema,
  title: z.string().trim().min(1, "Informe o título.").max(160),
  description: z.string().trim().max(2000).default(""),
  due_in_days: z.coerce.number().int().min(0).max(365).default(0),
  priority: taskPrioritySchema.default("normal"),
});

export const tagInputSchema = z.object({
  name: z.string().trim().toLowerCase().min(1, "Informe o nome.").max(40),
  color: colorSchema.default("gray"),
});

export const customFieldDefInputSchema = z.object({
  entity: z.enum(["contact", "lead", "company"]),
  label: z.string().trim().min(1, "Informe o rótulo.").max(60),
  key: z.preprocess(emptyToNull, z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use letras minúsculas, números e _.").nullable()).optional(),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z
    .preprocess(
      (v) => (typeof v === "string" ? v.split(/\r?\n|,/) : v),
      z.array(z.string().trim().max(60)).max(100),
    )
    .transform((l) => [...new Set(l.filter(Boolean))])
    .default([]),
  required: z.boolean().default(false),
}).refine((v) => !["select", "multiselect"].includes(v.type) || v.options.length > 0, {
  message: "Informe as opções (uma por linha).",
  path: ["options"],
});

export const CUSTOM_FIELD_ENTITY_LABELS = { contact: "Contato", lead: "Lead", company: "Empresa" } as const;
