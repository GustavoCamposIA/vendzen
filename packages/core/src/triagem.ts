import { z } from "zod";
import { findTeamMate, type TeamMate } from "./equipe";
import { uuidSchema } from "./schemas";

/**
 * Triagem por número (Fase 11b, ADR 0038): uma chamada curta lê as mensagens do cliente e
 * escolhe o agente. Aqui ficam só as regras puras: a pergunta, a leitura da resposta e o
 * formulário. Quem chama o modelo e grava a decisão é o worker (`jobs/agent-routing.ts`).
 */

/** Tentativas de "ainda não dá para saber" (ou erro) antes de ficar com o reserva. */
export const ROUTER_MAX_ATTEMPTS = 3;
/** A resposta da triagem é um JSON pequeno. */
export const ROUTER_MAX_TOKENS = 300;
/** Mensagens do cliente que a triagem lê (as mais recentes, cortadas). */
export const ROUTER_INPUT_CHARS = 2000;

export type RouterOutcome = "escolheu" | "nao_sabe" | "erro";
export type RouterConfidence = "alta" | "media" | "baixa";

export const ROUTER_OUTCOME_LABELS: Record<RouterOutcome, string> = {
  escolheu: "Escolheu",
  nao_sabe: "Ainda não sabia",
  erro: "Falhou",
};
export const ROUTER_CONFIDENCE_LABELS: Record<RouterConfidence, string> = { alta: "alta", media: "média", baixa: "baixa" };

export type RouterVerdict =
  | { kind: "chosen"; agent: TeamMate; reason: string; confidence: RouterConfidence | null }
  | { kind: "unsure"; reason: string; confidence: RouterConfidence | null }
  | { kind: "invalid"; error: string };

/** A pergunta para o modelo: quem atende o quê, as instruções da empresa e o que o cliente disse. */
export function routerPrompt(input: { members: readonly TeamMate[]; instructions: string; customerText: string }): {
  system: string;
  user: string;
} {
  const list = input.members.map((m) => `- ${m.name}: ${m.description.trim() || "sem descrição"}`).join("\n");
  const extra = input.instructions.trim() ? `\n\nInstruções da empresa:\n${input.instructions.trim()}` : "";
  const system = `Você é a triagem de atendimento de uma empresa no WhatsApp. Você não conversa com o cliente: só escolhe qual agente deve atender, pelo assunto das mensagens.

Agentes (nome: o que atende):
${list}${extra}

Responda só com um JSON, sem texto antes ou depois:
{"agente": "<nome exato de um agente da lista, ou null se ainda não dá para saber>", "motivo": "<uma frase curta>", "certeza": "alta" | "media" | "baixa"}

Use null quando a mensagem não diz o assunto (um "oi", um "bom dia", uma figurinha). Nunca invente um nome fora da lista.`;
  const text = input.customerText.trim();
  const user = `Mensagens do cliente:\n${text.length > ROUTER_INPUT_CHARS ? `…${text.slice(-ROUTER_INPUT_CHARS)}` : text}`;
  return { system, user };
}

const verdictSchema = z.object({
  agente: z.string().trim().max(120).nullable().optional(),
  motivo: z.string().trim().max(500).optional().default(""),
  certeza: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (v === "média" ? "media" : v))
    .pipe(z.enum(["alta", "media", "baixa"]))
    .optional()
    .catch(undefined),
});

/** Lê a resposta da triagem. Tolera texto em volta e cercas de código; agente fora da lista = inválido. */
export function parseRouterVerdict(text: string, members: readonly TeamMate[]): RouterVerdict {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { kind: "invalid", error: "A triagem não respondeu um JSON." };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { kind: "invalid", error: "A triagem respondeu um JSON quebrado." };
  }
  const parsed = verdictSchema.safeParse(raw);
  if (!parsed.success) return { kind: "invalid", error: "A triagem respondeu fora do formato." };
  const { agente, motivo, certeza } = parsed.data;
  const reason = motivo.slice(0, 500);
  const confidence = certeza ?? null;
  const name = agente?.trim();
  if (!name || ["null", "nenhum", "-"].includes(name.toLowerCase())) return { kind: "unsure", reason, confidence };
  const agent = findTeamMate(members, name);
  if (!agent) return { kind: "invalid", error: `A triagem escolheu "${name.slice(0, 80)}", que não está na lista.` };
  return { kind: "chosen", agent, reason, confidence };
}

/**
 * O que fazer com a decisão: passar para o escolhido, seguir com o reserva tentando de novo na
 * próxima mensagem, ou parar de tentar (o reserva fica).
 */
export function routerNextStep(
  verdict: RouterVerdict | { kind: "error" },
  ctx: { attempt: number; ownerId: string },
): { action: "transfer"; to: TeamMate } | { action: "keep"; retry: boolean } {
  if (verdict.kind === "chosen") {
    return verdict.agent.id === ctx.ownerId ? { action: "keep", retry: false } : { action: "transfer", to: verdict.agent };
  }
  return { action: "keep", retry: ctx.attempt < ROUTER_MAX_ATTEMPTS };
}

const routerStatus = z.enum(["active", "paused"]);

/** Formulário da triagem (tela e API). */
export const aiRouterInputSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome à triagem.").max(80, "Nome com no máximo 80 caracteres."),
    status: routerStatus.default("active"),
    model: z
      .string()
      .trim()
      .max(120, "Modelo com no máximo 120 caracteres.")
      .optional()
      .transform((v) => v || null),
    instructions: z.string().trim().max(2000, "Instruções com no máximo 2.000 caracteres.").default(""),
    fallback_agent_id: uuidSchema,
    member_ids: z.preprocess(
      (v) => [...new Set(v == null || v === "" ? [] : Array.isArray(v) ? v : [v])],
      z.array(uuidSchema).min(2, "Escolha pelo menos dois agentes.").max(20, "Uma triagem tem no máximo 20 agentes."),
    ),
  });
export type AiRouterInput = z.infer<typeof aiRouterInputSchema>;

/** Edição parcial (API PATCH): só o que veio. */
export const aiRouterPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  status: routerStatus.optional(),
  model: z.string().trim().max(120).nullable().optional(),
  instructions: z.string().trim().max(2000).optional(),
  fallback_agent_id: uuidSchema.optional(),
  member_ids: z.array(uuidSchema).min(2).max(20).optional(),
});
export type AiRouterPatch = z.infer<typeof aiRouterPatchSchema>;
