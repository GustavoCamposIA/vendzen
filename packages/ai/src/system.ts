import type { AiBlock, AiMessage } from "./types";

/**
 * Para provedores que não aceitam `system` no meio da conversa (ADR 0028): o contexto do turno
 * vai para o fim do prompt fixo e sai da lista. O prompt fixo continua sendo o começo (cache por
 * prefixo, quando o provedor tem).
 */
export function liftSystemMessages(system: string[], messages: AiMessage[]): { system: string[]; messages: AiMessage[] } {
  const lifted: string[] = [];
  const rest: AiMessage[] = [];
  for (const m of messages) {
    if (m.role !== "system") rest.push(m);
    else lifted.push(typeof m.content === "string" ? m.content : textOfBlocks(m.content));
  }
  return { system: [...system, ...lifted.filter(Boolean)], messages: rest };
}

function textOfBlocks(blocks: AiBlock[]): string {
  return blocks
    .filter((b): b is Extract<AiBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}
