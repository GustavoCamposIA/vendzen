import { z } from "zod";
import { NOTIFY_TEAM_TARGETS, type NotifyTeamTarget } from "./avisos";
import { formatPhone } from "./br";
import { formatMoney } from "./money";
import { uuidSchema } from "./schemas";

/**
 * Automações QUANDO/SE/ENTÃO (Fase 5b, ADR 0023). Regras puras: gatilhos e parâmetros,
 * condições estruturadas (sem código livre), ações validadas por Zod e variáveis do texto.
 * O worker carrega o contexto do banco e executa; aqui só se decide.
 */

export const AUTOMATION_MAX_DEPTH = 3;
export const AUTOMATION_ORG_HOURLY_LIMIT = 2000;
export const AUTOMATION_FAIL_PAUSE = 20;
export const AUTOMATION_MAX_ACTIONS = 20;
export const AUTOMATION_WEBHOOK_TIMEOUT_MS = 10_000;
export const AUTOMATION_WEBHOOK_MAX_ATTEMPTS = 3;

export const AUTOMATION_TRIGGERS = {
  "capture.received": "Formulário ou webhook recebido",
  "lead.created": "Lead criado",
  "lead.stage_changed": "Lead mudou de etapa",
  "lead.won": "Lead ganho",
  "lead.lost": "Lead perdido",
  "lead.tag_added": "Tag adicionada ao lead",
  "lead.tag_removed": "Tag removida do lead",
  "contact.tag_added": "Tag adicionada ao contato",
  "contact.tag_removed": "Tag removida do contato",
  "message.received": "Mensagem recebida no WhatsApp",
  "conversation.resolved": "Conversa resolvida",
  "lead.idle": "Lead parado na etapa",
  "date.reached": "Data do contato ou do lead",
  "conversation.no_reply": "Conversa sem resposta da equipe",
  "booking.scheduled": "Reunião agendada",
  "booking.cancelled": "Reunião cancelada",
  "booking.no_show": "Não compareceu à reunião",
  "followup.replied": "Respondeu ao follow-up",
  "followup.finished": "Follow-up terminou sem resposta",
} as const;
export type AutomationTrigger = keyof typeof AUTOMATION_TRIGGERS;
export const TIME_TRIGGERS: AutomationTrigger[] = ["lead.idle", "date.reached", "conversation.no_reply"];

export const AUTOMATION_STATUS_LABELS = { pausada: "Pausada", ativa: "Ativa", pausada_por_erro: "Pausada por erros" } as const;
export const AUTOMATION_RUN_STATUS_LABELS = {
  executando: "Executando",
  ok: "Concluída",
  erro: "Erro",
  retida: "Aguardando",
  pulada: "Pulada",
} as const;
export const AUTOMATION_STEP_STATUS_LABELS = { ok: "Feito", pulada: "Pulado", erro: "Erro", aguardando: "Aguardando" } as const;

// ---------------------------------------------------------------------------
// Parâmetros dos gatilhos
// ---------------------------------------------------------------------------

const optUuid = uuidSchema.optional();
const tagName = z.string().trim().min(1).max(40);
const hours = z.coerce.number().min(0.05, "Mínimo de 3 minutos.").max(8760);

export const DATE_FIELDS = {
  "contact.birth_date": "Aniversário do contato",
  "lead.expected_close_at": "Previsão de fechamento do lead",
} as const;

const TRIGGER_PARAM_SCHEMAS: Record<AutomationTrigger, z.ZodType> = {
  "capture.received": z.object({ source_id: optUuid, only_new_contact: z.boolean().optional(), skip_test: z.boolean().optional() }),
  "lead.created": z.object({ pipeline_id: optUuid, stage_id: optUuid, source: z.string().trim().max(40).optional() }),
  "lead.stage_changed": z.object({ pipeline_id: optUuid, to_stage_id: optUuid, from_stage_id: optUuid }),
  "lead.won": z.object({ pipeline_id: optUuid }),
  "lead.lost": z.object({ pipeline_id: optUuid }),
  "lead.tag_added": z.object({ tag: tagName.optional() }),
  "lead.tag_removed": z.object({ tag: tagName.optional() }),
  "contact.tag_added": z.object({ tag: tagName.optional() }),
  "contact.tag_removed": z.object({ tag: tagName.optional() }),
  "message.received": z.object({ channel_session_id: optUuid }),
  "conversation.resolved": z.object({ channel_session_id: optUuid }),
  "lead.idle": z.object({ hours, pipeline_id: optUuid, stage_id: optUuid }),
  "date.reached": z.object({
    field: z.string().regex(/^(contact\.birth_date|lead\.expected_close_at|(contact|lead)\.custom\.[a-z][a-z0-9_]{0,39})$/, "Campo de data inválido."),
    offset_days: z.coerce.number().int().min(-365).max(365).default(0),
    hour: z.coerce.number().int().min(0).max(23).default(9),
  }),
  "conversation.no_reply": z.object({ hours }),
  "booking.scheduled": z.object({ event_type_id: optUuid }),
  "booking.cancelled": z.object({ event_type_id: optUuid }),
  "booking.no_show": z.object({ event_type_id: optUuid }),
  "followup.replied": z.object({ flow_id: optUuid }),
  "followup.finished": z.object({ flow_id: optUuid }),
};

/** Dados do evento (gravados pelo trigger) que os parâmetros filtram. */
export type DomainEventData = Record<string, unknown>;

/** O evento casa com os parâmetros do gatilho da regra? (os gatilhos de tempo já nascem filtrados) */
export function triggerMatches(trigger: AutomationTrigger, params: Record<string, unknown>, data: DomainEventData): boolean {
  const eq = (key: string, dataKey = key) => params[key] == null || params[key] === "" || params[key] === data[dataKey];
  switch (trigger) {
    case "capture.received":
      if (params.only_new_contact && !data.contact_created) return false;
      if (params.skip_test && data.is_test) return false;
      return eq("source_id");
    case "lead.created":
      return eq("pipeline_id") && eq("stage_id") && eq("source");
    case "lead.stage_changed":
      return eq("pipeline_id") && eq("to_stage_id", "to") && eq("from_stage_id", "from");
    case "lead.won":
    case "lead.lost":
      return eq("pipeline_id");
    case "lead.tag_added":
    case "lead.tag_removed":
    case "contact.tag_added":
    case "contact.tag_removed":
      return params.tag == null || params.tag === "" || normText(String(params.tag)) === normText(String(data.tag ?? ""));
    case "message.received":
    case "conversation.resolved":
      return eq("channel_session_id");
    case "booking.scheduled":
    case "booking.cancelled":
    case "booking.no_show":
      return eq("event_type_id");
    case "followup.replied":
    case "followup.finished":
      return eq("flow_id");
    default:
      return true;
  }
}

// ---------------------------------------------------------------------------
// Condições
// ---------------------------------------------------------------------------

export const CONDITION_FIELDS = {
  "contact.tags": { label: "Tags do contato", type: "list" },
  "contact.source": { label: "Origem do contato", type: "text" },
  "contact.email": { label: "E-mail do contato", type: "text" },
  "contact.phone": { label: "Telefone do contato", type: "text" },
  "contact.owner": { label: "Responsável pelo contato", type: "user" },
  "lead.pipeline": { label: "Funil do lead", type: "pipeline" },
  "lead.stage": { label: "Etapa do lead", type: "stage" },
  "lead.value": { label: "Valor do lead (R$)", type: "money" },
  "lead.source": { label: "Origem do lead", type: "text" },
  "lead.tags": { label: "Tags do lead", type: "list" },
  "lead.owner": { label: "Responsável pelo lead", type: "user" },
  "message.body": { label: "Texto da mensagem", type: "text" },
  "conversation.channel": { label: "Número de WhatsApp", type: "channel" },
  "conversation.sector": { label: "Setor da conversa", type: "sector" },
  "capture.source": { label: "Fonte de captação", type: "capture_source" },
  "capture.utm_source": { label: "utm_source", type: "text" },
  "capture.utm_medium": { label: "utm_medium", type: "text" },
  "capture.utm_campaign": { label: "utm_campaign", type: "text" },
  "time.weekday": { label: "Dia da semana", type: "weekday" },
  "time.hour": { label: "Hora (fuso da organização)", type: "number" },
} as const;
export type ConditionField = keyof typeof CONDITION_FIELDS | `contact.custom.${string}` | `lead.custom.${string}`;

export const CONDITION_OPS = {
  eq: "é igual a",
  neq: "é diferente de",
  contains: "contém",
  not_contains: "não contém",
  gt: "maior que",
  gte: "maior ou igual a",
  lt: "menor que",
  lte: "menor ou igual a",
  is_set: "está preenchido",
  is_empty: "está vazio",
} as const;
export type ConditionOp = keyof typeof CONDITION_OPS;

export const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"] as const;

const conditionFieldSchema = z
  .string()
  .refine((f) => f in CONDITION_FIELDS || /^(contact|lead)\.custom\.[a-z][a-z0-9_]{0,39}$/.test(f), "Campo de condição inválido.");

export const conditionSchema = z.object({
  field: conditionFieldSchema,
  op: z.enum(Object.keys(CONDITION_OPS) as [ConditionOp, ...ConditionOp[]]),
  value: z.union([z.string().max(500), z.number(), z.array(z.string().max(200)).max(50)]).optional(),
});
export type Condition = z.infer<typeof conditionSchema>;

export const conditionsSchema = z.object({
  mode: z.enum(["all", "any"]).default("all"),
  items: z.array(conditionSchema).max(20).default([]),
});
export type Conditions = z.infer<typeof conditionsSchema>;

/** Contexto que o worker monta a partir do evento (só o que a regra pode consultar). */
export type ConditionContext = {
  contact: { tags: string[]; source: string | null; email: string | null; phone: string | null; owner: string | null; custom: Record<string, unknown> } | null;
  lead: {
    pipeline: string;
    stage: string;
    value_cents: number;
    source: string | null;
    tags: string[];
    owner: string | null;
    custom: Record<string, unknown>;
  } | null;
  message: { body: string | null } | null;
  conversation: { channel: string | null; sector: string | null } | null;
  capture: { source: string; utm: Record<string, string | undefined> } | null;
  /** Agora no fuso da organização. */
  local: { weekday: number; hour: number };
};

export function normText(v: string): string {
  return v
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function conditionValue(ctx: ConditionContext, field: string): unknown {
  const custom = /^(contact|lead)\.custom\.(.+)$/.exec(field);
  if (custom) return (custom[1] === "contact" ? ctx.contact?.custom : ctx.lead?.custom)?.[custom[2]!] ?? null;
  switch (field) {
    case "contact.tags":
      return ctx.contact?.tags ?? [];
    case "contact.source":
      return ctx.contact?.source ?? null;
    case "contact.email":
      return ctx.contact?.email ?? null;
    case "contact.phone":
      return ctx.contact?.phone ?? null;
    case "contact.owner":
      return ctx.contact?.owner ?? null;
    case "lead.pipeline":
      return ctx.lead?.pipeline ?? null;
    case "lead.stage":
      return ctx.lead?.stage ?? null;
    case "lead.value":
      return ctx.lead ? ctx.lead.value_cents / 100 : null;
    case "lead.source":
      return ctx.lead?.source ?? null;
    case "lead.tags":
      return ctx.lead?.tags ?? [];
    case "lead.owner":
      return ctx.lead?.owner ?? null;
    case "message.body":
      return ctx.message?.body ?? null;
    case "conversation.channel":
      return ctx.conversation?.channel ?? null;
    case "conversation.sector":
      return ctx.conversation?.sector ?? null;
    case "capture.source":
      return ctx.capture?.source ?? null;
    case "capture.utm_source":
    case "capture.utm_medium":
    case "capture.utm_campaign":
      return ctx.capture?.utm[field.slice(8)] ?? null;
    case "time.weekday":
      return ctx.local.weekday;
    case "time.hour":
      return ctx.local.hour;
    default:
      return null;
  }
}

const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);

function compareOne(actual: unknown, op: ConditionOp, expected: unknown): boolean {
  if (op === "is_set") return !isEmpty(actual);
  if (op === "is_empty") return isEmpty(actual);
  const expectedList = Array.isArray(expected) ? expected : [expected];
  if (Array.isArray(actual)) {
    const set = new Set(actual.map((a) => normText(String(a))));
    const hit = expectedList.some((e) => set.has(normText(String(e))));
    if (op === "contains" || op === "eq") return hit;
    if (op === "not_contains" || op === "neq") return !hit;
    return false;
  }
  if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
    const a = Number(actual);
    const e = Number(expectedList[0]);
    if (!Number.isFinite(a) || !Number.isFinite(e) || isEmpty(actual)) return false;
    return op === "gt" ? a > e : op === "gte" ? a >= e : op === "lt" ? a < e : a <= e;
  }
  const a = actual == null ? "" : normText(String(actual));
  const matches = (e: unknown) => {
    const ev = normText(String(e ?? ""));
    return op === "contains" || op === "not_contains" ? ev !== "" && a.includes(ev) : a === ev;
  };
  const any = expectedList.some(matches);
  return op === "neq" || op === "not_contains" ? !any : any;
}

/** Todas (ou alguma) as condições valem? Lista vazia = sempre. */
export function evaluateConditions(conditions: Conditions, ctx: ConditionContext): boolean {
  if (!conditions.items.length) return true;
  const results = conditions.items.map((c) => compareOne(conditionValue(ctx, c.field), c.op, c.value));
  return conditions.mode === "any" ? results.some(Boolean) : results.every(Boolean);
}

// ---------------------------------------------------------------------------
// Variáveis do texto
// ---------------------------------------------------------------------------

export const TEMPLATE_VARIABLES = {
  "contato.nome": "Nome do contato",
  "contato.primeiro_nome": "Primeiro nome do contato",
  "contato.telefone": "Telefone do contato",
  "contato.email": "E-mail do contato",
  "lead.titulo": "Título do lead",
  "lead.etapa": "Etapa do lead",
  "lead.funil": "Funil do lead",
  "lead.valor": "Valor do lead",
  "empresa.nome": "Nome da sua empresa",
  "responsavel.nome": "Nome do responsável",
  "responsavel.primeiro_nome": "Primeiro nome do responsável",
} as const;
export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;

const VAR_RE = /\{\{\s*([a-z_.]+)\s*\}\}/g;

/** Variáveis desconhecidas no texto (para recusar ao salvar). */
export function unknownTemplateVariables(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(VAR_RE)) if (!(m[1]! in TEMPLATE_VARIABLES)) out.add(m[1]!);
  return [...out];
}

/** Troca as variáveis pelos valores; sem valor = vazio (e espaços duplos somem). */
export function renderTemplate(text: string, values: Partial<Record<TemplateVariable, string | null | undefined>>): string {
  return text
    .replace(VAR_RE, (_, key: string) => (values[key as TemplateVariable] ?? "").toString())
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ([,.!?])/g, "$1")
    .trim();
}

export function firstName(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

// ---------------------------------------------------------------------------
// Ações
// ---------------------------------------------------------------------------

export const AUTOMATION_ACTIONS = {
  tag_add: "Adicionar tag",
  tag_remove: "Remover tag",
  lead_create: "Criar lead",
  lead_move: "Mover lead de etapa",
  lead_win: "Marcar lead como ganho",
  lead_lose: "Marcar lead como perdido",
  lead_assign: "Atribuir responsável pelo lead",
  conversation_assign: "Atribuir conversa (pessoa ou setor)",
  task_create: "Criar tarefa",
  task_plan: "Aplicar o plano de tarefas da etapa",
  field_set: "Definir campo",
  whatsapp_send: "Enviar WhatsApp",
  webhook_call: "Chamar webhook externo",
  notify_team: "Notificar a equipe",
  followup_start: "Iniciar follow-up",
  followup_stop: "Parar follow-up",
  wait: "Esperar",
} as const;
export type AutomationActionType = keyof typeof AUTOMATION_ACTIONS;

export const templatedTextSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Escreva o texto.")
    .max(max)
    .superRefine((t, ctx) => {
      const bad = unknownTemplateVariables(t);
      if (bad.length) ctx.addIssue({ code: "custom", message: `Variável desconhecida: ${bad.map((b) => `{{${b}}}`).join(", ")}.` });
    });

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url("Endereço inválido.")
  .refine((u) => /^https:\/\//i.test(u), "Use um endereço https://.");

export const automationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tag_add"), target: z.enum(["contact", "lead"]), tag: tagName }),
  z.object({ type: z.literal("tag_remove"), target: z.enum(["contact", "lead"]), tag: tagName }),
  z.object({ type: z.literal("lead_create"), pipeline_id: uuidSchema, stage_id: uuidSchema, title: templatedTextSchema(160).optional() }),
  z.object({ type: z.literal("lead_move"), stage_id: uuidSchema }),
  z.object({ type: z.literal("lead_win") }),
  z.object({ type: z.literal("lead_lose"), lost_reason_id: uuidSchema, note: z.string().trim().max(500).optional() }),
  z
    .object({ type: z.literal("lead_assign"), mode: z.enum(["fixo", "rodizio"]), user_id: uuidSchema.optional(), pool: z.array(uuidSchema).max(50).optional() })
    .refine((a) => (a.mode === "fixo" ? !!a.user_id : !!a.pool?.length), "Escolha o responsável (ou quem entra no rodízio)."),
  z
    .object({ type: z.literal("conversation_assign"), user_id: uuidSchema.optional(), sector_id: uuidSchema.optional() })
    .refine((a) => a.user_id || a.sector_id, "Escolha a pessoa ou o setor."),
  z.object({
    type: z.literal("task_create"),
    title: templatedTextSchema(160),
    description: z.string().trim().max(2000).optional(),
    due_in_hours: z.coerce.number().min(0).max(8760).default(24),
    assignee: z.union([z.enum(["lead_owner", "contact_owner", "none"]), uuidSchema]).default("lead_owner"),
  }),
  z.object({ type: z.literal("task_plan") }),
  z.object({
    type: z.literal("field_set"),
    target: z.enum(["contact", "lead"]),
    key: z.string().regex(/^(expected_close_at|custom\.[a-z][a-z0-9_]{0,39})$/, "Campo inválido."),
    value: z.string().trim().max(500),
  }),
  z.object({ type: z.literal("whatsapp_send"), text: templatedTextSchema(4000) }),
  z.object({ type: z.literal("webhook_call"), url: httpsUrl }),
  z
    .object({
      type: z.literal("notify_team"),
      target: z.enum(Object.keys(NOTIFY_TEAM_TARGETS) as [NotifyTeamTarget, ...NotifyTeamTarget[]]),
      user_id: uuidSchema.optional(),
      role: z.enum(["agent", "manager", "admin"]).optional(),
      sector_id: uuidSchema.optional(),
      title: templatedTextSchema(200),
      body: z
        .string()
        .trim()
        .max(500)
        .superRefine((t, ctx) => {
          const bad = unknownTemplateVariables(t);
          if (bad.length) ctx.addIssue({ code: "custom", message: `Variável desconhecida: ${bad.map((b) => `{{${b}}}`).join(", ")}.` });
        })
        .optional(),
    })
    .refine((a) => a.target !== "usuario" || !!a.user_id, { message: "Escolha a pessoa.", path: ["user_id"] })
    .refine((a) => a.target !== "papel" || !!a.role, { message: "Escolha o papel.", path: ["role"] })
    .refine((a) => a.target !== "setor" || !!a.sector_id, { message: "Escolha o setor.", path: ["sector_id"] }),
  z.object({ type: z.literal("followup_start"), flow_id: uuidSchema }),
  z.object({ type: z.literal("followup_stop") }),
  z.object({ type: z.literal("wait"), minutes: z.coerce.number().int().min(1).max(43_200) }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

const ruleBase = z.object({
  name: z.string().trim().min(1, "Dê um nome à regra.").max(80),
  description: z.string().trim().max(500).default(""),
  trigger: z.enum(Object.keys(AUTOMATION_TRIGGERS) as [AutomationTrigger, ...AutomationTrigger[]]),
  trigger_params: z.record(z.string(), z.unknown()).default({}),
  conditions: conditionsSchema.default({ mode: "all", items: [] }),
  actions: z.array(automationActionSchema).min(1, "Adicione pelo menos uma ação.").max(AUTOMATION_MAX_ACTIONS),
  max_per_contact: z.coerce.number().int().min(1).max(1000).default(1),
  window_hours: z.coerce.number().int().min(1).max(8760).default(24),
  channel_session_id: uuidSchema.nullish(),
});

function refineRule(rule: z.infer<typeof ruleBase>, ctx: z.RefinementCtx) {
  const params = TRIGGER_PARAM_SCHEMAS[rule.trigger].safeParse(rule.trigger_params);
  if (!params.success) {
    for (const issue of params.error.issues) ctx.addIssue({ code: "custom", path: ["trigger_params", ...issue.path], message: issue.message });
  } else {
    rule.trigger_params = params.data as Record<string, unknown>;
  }
  if (rule.actions.at(-1)?.type === "wait") ctx.addIssue({ code: "custom", path: ["actions"], message: "Esperar só faz sentido antes de outra ação." });
}

export const automationRuleSchema = ruleBase.superRefine(refineRule);
export type AutomationRuleInput = z.infer<typeof automationRuleSchema>;

export const automationRuleUpdateSchema = ruleBase.partial().superRefine((rule, ctx) => {
  if (rule.trigger) refineRule(rule as z.infer<typeof ruleBase>, ctx);
});

/** A regra manda mensagem de WhatsApp? (a tela avisa do risco de banimento e de base legal) */
export function ruleSendsWhatsApp(actions: { type: string }[]): boolean {
  return actions.some((a) => a.type === "whatsapp_send");
}

/** Assinatura do "chamar webhook": `t=<unix>,v1=<hmac-sha256 de "t.corpo">`. */
export function webhookSignatureBase(timestamp: number, body: string): string {
  return `${timestamp}.${body}`;
}

/** Horário local (dia da semana e hora) num fuso IANA. */
export function localClock(now: Date, timeZone: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd), hour };
}

/** Modelos prontos da tela (o gerente ajusta antes de salvar; nascem pausados). */
export const AUTOMATION_TEMPLATES: { key: string; name: string; description: string; trigger: AutomationTrigger; trigger_params: Record<string, unknown>; actions: AutomationAction[] }[] = [
  {
    key: "boas_vindas",
    name: "Boas-vindas ao lead do formulário",
    description: "Quem preenche o formulário recebe a tag e uma mensagem no WhatsApp.",
    trigger: "capture.received",
    trigger_params: { skip_test: false },
    actions: [
      { type: "tag_add", target: "contact", tag: "formulario" },
      { type: "whatsapp_send", text: "Olá, {{contato.primeiro_nome}}! Recebemos seu contato. Em instantes alguém da {{empresa.nome}} fala com você por aqui." },
    ],
  },
  {
    key: "lead_parado",
    name: "Lead parado 3 dias → tarefa para o responsável",
    description: "Cria uma tarefa quando o lead fica 3 dias na mesma etapa.",
    trigger: "lead.idle",
    trigger_params: { hours: 72 },
    actions: [{ type: "task_create", title: "Retomar contato com {{contato.nome}}", due_in_hours: 4, assignee: "lead_owner" }],
  },
  {
    key: "ganhou",
    name: "Ganhou → mensagem de agradecimento",
    description: "Agradece no WhatsApp quando o lead é ganho.",
    trigger: "lead.won",
    trigger_params: {},
    actions: [{ type: "whatsapp_send", text: "{{contato.primeiro_nome}}, obrigado pela confiança! Qualquer dúvida, é só chamar aqui." }],
  },
  {
    key: "sem_resposta",
    name: "Conversa sem resposta há 1 hora → tag de atenção",
    description: "Marca o contato para a equipe priorizar.",
    trigger: "conversation.no_reply",
    trigger_params: { hours: 1 },
    actions: [{ type: "tag_add", target: "contact", tag: "sem-resposta" }],
  },
];

// ---------------------------------------------------------------------------
// Retrato do contexto (worker e "testar regra" da tela montam do banco; aqui vira
// o contexto das condições e os valores das variáveis do texto)
// ---------------------------------------------------------------------------

export type AutomationSnapshot = {
  org: { name: string; timezone: string; currency: string };
  contact: {
    id: string;
    name: string;
    phone_e164: string | null;
    email: string | null;
    tags: string[];
    source: string | null;
    owner_user_id: string | null;
    custom_fields: unknown;
  } | null;
  lead: {
    id: string;
    title: string;
    pipeline_id: string;
    stage_id: string;
    value_cents: string | number;
    currency: string;
    source: string | null;
    tags: string[];
    owner_user_id: string | null;
    custom_fields: unknown;
    stage_name: string;
    pipeline_name: string;
  } | null;
  conversation: { channel_session_id: string; sector_id: string | null } | null;
  message: { body: string | null } | null;
  capture: { source_id: string; utm: Record<string, string> } | null;
  /** Nome do responsável (do lead, senão do contato). */
  ownerName: string | null;
};

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function snapshotConditionContext(s: AutomationSnapshot, now = new Date()): ConditionContext {
  return {
    contact: s.contact
      ? { tags: s.contact.tags, source: s.contact.source, email: s.contact.email, phone: s.contact.phone_e164, owner: s.contact.owner_user_id, custom: objectOf(s.contact.custom_fields) }
      : null,
    lead: s.lead
      ? {
          pipeline: s.lead.pipeline_id,
          stage: s.lead.stage_id,
          value_cents: Number(s.lead.value_cents),
          source: s.lead.source,
          tags: s.lead.tags,
          owner: s.lead.owner_user_id,
          custom: objectOf(s.lead.custom_fields),
        }
      : null,
    message: s.message,
    conversation: s.conversation ? { channel: s.conversation.channel_session_id, sector: s.conversation.sector_id } : null,
    capture: s.capture ? { source: s.capture.source_id, utm: s.capture.utm } : null,
    local: localClock(now, s.org.timezone),
  };
}

export function snapshotTemplateValues(s: AutomationSnapshot): Partial<Record<TemplateVariable, string | null>> {
  const value = s.lead ? Number(s.lead.value_cents) : 0;
  return {
    "contato.nome": s.contact?.name ?? null,
    "contato.primeiro_nome": firstName(s.contact?.name),
    "contato.telefone": s.contact?.phone_e164 ? formatPhone(s.contact.phone_e164) : null,
    "contato.email": s.contact?.email ?? null,
    "lead.titulo": s.lead?.title ?? null,
    "lead.etapa": s.lead?.stage_name ?? null,
    "lead.funil": s.lead?.pipeline_name ?? null,
    "lead.valor": s.lead && value > 0 && Number.isSafeInteger(value) ? formatMoney({ amountCents: value, currency: s.lead.currency || s.org.currency }) : null,
    "empresa.nome": s.org.name,
    "responsavel.nome": s.ownerName,
    "responsavel.primeiro_nome": firstName(s.ownerName),
  };
}
