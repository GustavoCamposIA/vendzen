import { z } from "zod";
import { uuidSchema } from "./schemas";

/**
 * Equipe de agentes de IA (Fase 11a, ADR 0038): um agente passa a conversa para um colega da
 * lista da versão. Regras puras: quem pode receber, o freio contra pingue-pongue, a ferramenta
 * com os nomes dos colegas e o aviso para quem recebe.
 */

/** Colega que pode receber a conversa (ativo e publicado). */
export type TeamMate = { id: string; name: string; description: string };

/** Uma passagem já feita na conversa. */
export type TransferRecord = { from: string | null; to: string | null; at: Date };

/** Passagens entre agentes por conversa, numa janela de 24 h. */
export const MAX_TRANSFERS_PER_DAY = 3;
/** Devolver para quem já passou a conversa adiante, dentro disto, é laço. */
export const TRANSFER_LOOP_MINUTES = 30;
export const TRANSFER_LOOP_REASON = "Os agentes passaram a conversa de um para o outro demais.";

export type TransferVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Freio da passagem: no máximo `MAX_TRANSFERS_PER_DAY` em 24 h, e nada de mandar a conversa
 * para um agente que a passou adiante nos últimos `TRANSFER_LOOP_MINUTES`. Estourou → humano.
 */
export function transferGuard(recent: readonly TransferRecord[], next: { from: string; to: string; now: Date }): TransferVerdict {
  const dayAgo = next.now.getTime() - 24 * 3600_000;
  const loopFrom = next.now.getTime() - TRANSFER_LOOP_MINUTES * 60_000;
  const inDay = recent.filter((t) => t.at.getTime() > dayAgo);
  if (inDay.length >= MAX_TRANSFERS_PER_DAY) return { ok: false, reason: TRANSFER_LOOP_REASON };
  if (inDay.some((t) => t.from === next.to && t.at.getTime() > loopFrom)) return { ok: false, reason: TRANSFER_LOOP_REASON };
  return { ok: true };
}

/** Acha o colega pelo nome que o modelo escreveu (sem diferença de maiúsculas e acentos). */
export function findTeamMate(team: readonly TeamMate[], name: string): TeamMate | null {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const wanted = norm(name);
  return team.find((m) => norm(m.name) === wanted) ?? null;
}

/**
 * Definição da ferramenta `transferir_para_agente` com os colegas da versão. Os nomes vão
 * num enum e "o que cada um atende" na descrição: o modelo escolhe por eles.
 */
export function teamToolDefinition(team: readonly TeamMate[]) {
  const list = team.map((m) => `- ${m.name}: ${m.description.trim() || "sem descrição"}`).join("\n");
  return {
    name: "transferir_para_agente" as const,
    description:
      "Passa a conversa para um colega (outro agente de IA da empresa) quando o assunto for dele. Não se despeça nem avise a troca: o colega continua a conversa na hora e já sabe o que foi dito. Prefira esta ferramenta a passar para humano quando um colega cuida do assunto.\nColegas:\n" +
      list,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["agente", "motivo", "resumo"],
      properties: {
        agente: { type: "string", enum: team.map((m) => m.name), description: "Nome do colega, exatamente como na lista." },
        motivo: { type: "string", description: "Por que o assunto é desse colega (uma frase).", maxLength: 300 },
        resumo: { type: "string", description: "Resumo da conversa e do que o cliente quer, para o colega.", maxLength: 1500 },
      },
    },
  };
}

/** Aviso no contexto de quem acabou de receber a conversa. */
export type TransferArrival = { fromName: string; reason: string; summary: string; firstTime: boolean };

export function arrivalContext(a: TransferArrival): string {
  const lines = [
    `- Você acabou de receber esta conversa de ${a.fromName}, outro agente da empresa. Motivo: ${a.reason}`,
  ];
  if (a.summary.trim()) lines.push(`- Resumo de ${a.fromName}: ${a.summary.trim()}`);
  lines.push(
    a.firstTime
      ? "- O cliente ainda não falou com você: apresente-se em uma frase (nome e papel) e continue de onde a conversa parou, sem repetir perguntas já respondidas."
      : "- Você já falou com este cliente antes: continue de onde a conversa parou, sem repetir perguntas já respondidas.",
  );
  return lines.join("\n");
}

/** Colegas da versão (aba Equipe). Vazio = o agente não passa para ninguém. */
export const agentTeamSchema = z.object({
  transfer_agent_ids: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]),
    z.array(uuidSchema).max(20, "No máximo 20 colegas."),
  ),
});
