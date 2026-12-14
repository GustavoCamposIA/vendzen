import { z } from "zod";
import { inSendWindow, nextWindowOpening, zonedParts, zonedTimeToUtc, type SendWindow } from "./atendimento";
import { templatedTextSchema } from "./automacoes";
import { uuidSchema } from "./schemas";

/**
 * Follow-up (Fase 10b, ADR 0036): fluxos de mensagens de retomada para quem já falou com a
 * empresa e parou de responder. Regras puras: validação do fluxo, data do próximo passo e motivos
 * de parada. Quem roda é o worker (`followup.step`); quem inscreve, o banco.
 */

export const FOLLOWUP_MAX_STEPS = 5;
/** Quem terminou um fluxo só entra de novo nele depois disto. */
export const FOLLOWUP_REENTRY_DAYS = 30;
export const FOLLOWUP_MAX_WAIT_HOURS = 720;
/** Depois do último passo, quanto esperar a resposta antes de dar como "terminou sem resposta". */
export const FOLLOWUP_END_WAIT_HOURS = 24;
/** Erros seguidos (passo que não pôde sair por falha) até o fluxo pausar sozinho. */
export const FOLLOWUP_MAX_FAILURES = 10;
/** O passo escrito pela IA sai em até 2 balões. */
export const FOLLOWUP_AI_MAX_BUBBLES = 2;

export const FOLLOWUP_STATUS_LABELS = {
  pausado: "Pausado",
  ativo: "Ativo",
  pausado_por_erro: "Pausado por erros",
} as const;
export type FollowupStatus = keyof typeof FOLLOWUP_STATUS_LABELS;

export const FOLLOWUP_ENTRY_KINDS = {
  silencio: "Silêncio do cliente",
  etapa: "Etapa do funil",
  manual: "Manual (pela conversa ou por automação)",
  agenda: "Agenda (faltou ou cancelou)",
} as const;
export type FollowupEntryKind = keyof typeof FOLLOWUP_ENTRY_KINDS;

export const ENROLLMENT_STATUS_LABELS = {
  ativo: "Em andamento",
  respondeu: "Respondeu",
  concluido: "Terminou sem resposta",
  parado: "Parado",
} as const;
export type EnrollmentStatus = keyof typeof ENROLLMENT_STATUS_LABELS;

export const FOLLOWUP_STEP_STATUS_LABELS = { enviado: "Enviado", pulado: "Pulado", erro: "Erro" } as const;
export type FollowupStepStatus = keyof typeof FOLLOWUP_STEP_STATUS_LABELS;

export const FOLLOWUP_END_ACTIONS = {
  nada: "Não fazer nada",
  mover_etapa: "Mover o lead para uma etapa",
  perder: "Marcar o lead como perdido",
} as const;

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

const optionalId = uuidSchema.nullish().transform((v) => v ?? null);

export const FOLLOWUP_ENTRY_SCHEMAS = {
  silencio: z.object({
    hours: z.coerce.number().int().min(1, "Mínimo de 1 hora.").max(FOLLOWUP_MAX_WAIT_HOURS, "Máximo de 30 dias."),
    agent_id: optionalId,
    pipeline_id: optionalId,
    stage_id: optionalId,
  }),
  etapa: z.object({ stage_id: uuidSchema, stop_on_leave: z.boolean().default(true) }),
  manual: z.object({}),
  // Fase 12b (ADR 0043): falta ou cancelamento pelo cliente inscreve; reunião nova para.
  agenda: z.object({
    events: z.preprocess(
      (v) => [...new Set(v == null || v === "" ? [] : Array.isArray(v) ? v : [v])],
      z.array(z.enum(["nao_compareceu", "cancelada"])).min(1, "Escolha ao menos um evento da agenda."),
    ),
    event_type_id: optionalId,
  }),
} satisfies Record<FollowupEntryKind, z.ZodType>;

const waitHours = z.coerce.number().int().min(0).max(FOLLOWUP_MAX_WAIT_HOURS, "A espera vai até 30 dias.");

export const followupStepSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("texto"), wait_hours: waitHours, text: templatedTextSchema(1000) }),
  z.object({
    mode: z.literal("ia"),
    wait_hours: waitHours,
    agent_id: uuidSchema,
    instruction: z.string().trim().min(1, "Escreva a instrução do passo.").max(1000),
  }),
]);
export type FollowupStep = z.infer<typeof followupStepSchema>;

export const followupEndActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("nada") }),
  z.object({ type: z.literal("mover_etapa"), stage_id: uuidSchema }),
  z.object({ type: z.literal("perder"), lost_reason_id: uuidSchema, note: z.string().trim().max(500).optional() }),
]);
export type FollowupEndAction = z.infer<typeof followupEndActionSchema>;

const flowBase = z.object({
  name: z.string().trim().min(1, "Dê um nome ao fluxo.").max(80),
  description: z.string().trim().max(500).default(""),
  entry_kind: z.enum(Object.keys(FOLLOWUP_ENTRY_KINDS) as [FollowupEntryKind, ...FollowupEntryKind[]]),
  entry_params: z.record(z.string(), z.unknown()).default({}),
  steps: z.array(followupStepSchema).min(1, "Adicione ao menos um passo.").max(FOLLOWUP_MAX_STEPS, `No máximo ${FOLLOWUP_MAX_STEPS} passos.`),
  smart_time: z.boolean().default(false),
  end_action: followupEndActionSchema.default({ type: "nada" }),
});

export const followupFlowSchema = flowBase.transform((flow, ctx) => {
  flow.steps.forEach((s, i) => {
    if (i > 0 && s.wait_hours < 1) ctx.addIssue({ code: "custom", path: ["steps", i, "wait_hours"], message: "Do 2º passo em diante, espere ao menos 1 hora." });
  });
  const parsed = FOLLOWUP_ENTRY_SCHEMAS[flow.entry_kind].safeParse(flow.entry_params);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: ["entry_params", ...issue.path.map(String)], message: issue.message });
    return z.NEVER;
  }
  return { ...flow, entry_params: parsed.data as Record<string, unknown> };
});
export type FollowupFlowInput = z.input<typeof followupFlowSchema>;
export type FollowupFlow = z.output<typeof followupFlowSchema>;

export const FOLLOWUP_AGENDA_EVENTS = {
  nao_compareceu: "Não compareceu",
  cancelada: "Cancelou (pelo link ou pela conversa)",
} as const;

export const followupEnrollSchema = z.object({ conversation_id: uuidSchema });

/** Agentes de IA que os passos do fluxo usam (para conferir que são da empresa). */
export function followupAgentIds(steps: readonly FollowupStep[]): string[] {
  return [...new Set(steps.flatMap((s) => (s.mode === "ia" ? [s.agent_id] : [])))];
}

// ---------------------------------------------------------------------------
// Quando sai o próximo passo
// ---------------------------------------------------------------------------

/**
 * Hora do dia (no fuso da empresa) em que o contato mais responde. Precisa de ao menos 3
 * mensagens; empate fica com a hora mais cedo. Null = sem padrão (o passo sai na espera normal).
 */
export function typicalReplyHour(replies: readonly Date[], timeZone: string): number | null {
  if (replies.length < 3) return null;
  const count = new Array<number>(24).fill(0);
  for (const d of replies) count[zonedParts(d, timeZone).hour]! += 1;
  let best = 0;
  for (let h = 1; h < 24; h++) if (count[h]! > count[best]!) best = h;
  return count[best]! >= 2 ? best : null;
}

/**
 * Data do próximo passo: a espera depois da mensagem anterior; com horário inteligente, adiada
 * (no máximo 24 h) até a hora em que o contato costuma responder; e, com janela de envio, para a
 * próxima abertura dela. O envio confere a janela de novo (anti-ban), isto é só a previsão certa.
 */
export function followupDueAt(
  from: Date,
  waitHours: number,
  opts: { timeZone: string; window?: SendWindow | null; replyHour?: number | null },
): Date {
  let due = new Date(from.getTime() + waitHours * 3_600_000);
  if (opts.replyHour != null) {
    const p = zonedParts(due, opts.timeZone);
    let at = zonedTimeToUtc(p.year, p.month, p.day, opts.replyHour, 0, opts.timeZone);
    if (at.getTime() < due.getTime()) at = zonedTimeToUtc(p.year, p.month, p.day + 1, opts.replyHour, 0, opts.timeZone);
    due = at;
  }
  if (opts.window && !inSendWindow(due, opts.window, opts.timeZone)) due = nextWindowOpening(due, opts.window, opts.timeZone);
  return due;
}

// ---------------------------------------------------------------------------
// Quando para
// ---------------------------------------------------------------------------

export type FollowupStopInput = {
  flowActive: boolean;
  contact: { anonymized: boolean; blocked: boolean; forceHuman: boolean } | null;
  optedOut: boolean;
  /** Status do lead da inscrição (null = sem lead). */
  leadStatus: "open" | "won" | "lost" | null;
  /** O passo da vez é escrito pela IA. */
  aiStep: boolean;
};

/** Motivo para parar antes de enviar o passo (null = segue). As respostas param por trigger. */
export function followupStopReason(i: FollowupStopInput): string | null {
  if (!i.flowActive) return "O fluxo foi pausado.";
  if (!i.contact || i.contact.anonymized) return "O contato foi anonimizado.";
  if (i.contact.blocked) return "O contato está bloqueado.";
  if (i.optedOut) return "O contato pediu para não receber mensagens (STOP).";
  if (i.leadStatus === "won") return "O lead foi ganho.";
  if (i.leadStatus === "lost") return "O lead foi perdido.";
  if (i.aiStep && i.contact.forceHuman) return "O contato está marcado para atendimento só por humanos.";
  return null;
}

// ---------------------------------------------------------------------------
// Passo escrito pela IA
// ---------------------------------------------------------------------------

export const FOLLOWUP_STOP_TOOL = {
  name: "encerrar_follow_up",
  description:
    "Encerra o follow-up sem mandar mensagem. Use quando a conversa mostra que o cliente já disse que não quer, pediu para esperar ou para não ser procurado, ou quando retomar agora seria inconveniente.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["motivo"],
    properties: { motivo: { type: "string", description: "Por que encerrar, em uma frase para a equipe.", maxLength: 300 } },
  },
} as const;

/** Regras do turno de follow-up: vêm depois das regras da plataforma e das instruções da empresa. */
export const FOLLOWUP_TURN_RULES = `Às vezes você vai retomar uma conversa por conta própria (follow-up): o cliente parou de responder.
- Não há mensagem nova do cliente para responder. Leia o histórico e escreva uma mensagem curta de retomada, em 1 ou 2 balões.
- Não repita o que já foi dito, não pressione e não cobre resposta. Uma pergunta no máximo.
- Se o histórico mostra que o cliente já disse não, pediu para esperar ou para não ser procurado, chame encerrar_follow_up e não escreva nada.`;

/**
 * Pedido do passo, como última mensagem (a API exige que a conversa termine no cliente): a
 * instrução da empresa e o contexto. Entre colchetes para o modelo não confundir com o cliente.
 */
export function followupTurnNote(stepNumber: number, totalSteps: number, instruction: string, context: string): string {
  return `[Vendzen — não é mensagem do cliente] O cliente não respondeu desde a última mensagem. Escreva agora o follow-up (passo ${stepNumber} de ${totalSteps}).
Instrução da empresa para este passo: ${instruction}

${context}`;
}
