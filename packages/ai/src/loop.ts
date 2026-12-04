import { textOf, toolUsesOf, type AiBlock, type AiMessage, type ChatRequest, type ChatResponse, type LlmProvider, type StopReason } from "./types";

/**
 * Laço de ferramentas de um turno (ADR 0018 §4): chama o modelo, executa as ferramentas
 * pedidas, devolve os resultados e repete, até o modelo terminar ou acabar o limite de voltas.
 * O conteúdo de cada resposta volta inteiro na chamada seguinte.
 */

export type ToolUse = Extract<AiBlock, { type: "tool_use" }>;
export type ToolExecution = { content: string; isError?: boolean };

export type LoopResult = {
  /** Texto a enviar: os textos de todas as respostas do turno, em ordem. */
  finalText: string;
  stopReason: StopReason;
  responses: ChatResponse[];
  toolRounds: number;
  /** Parou porque passou do limite de voltas de ferramenta. */
  exhausted: boolean;
};

export async function runToolLoop(opts: {
  provider: LlmProvider;
  request: ChatRequest;
  maxToolRounds: number;
  executeTool: (use: ToolUse) => Promise<ToolExecution>;
  /** Chamado depois de cada resposta (gravar custo já, mesmo que o turno falhe depois). */
  onResponse?: (res: ChatResponse, latencyMs: number) => Promise<void>;
  /** Chamado se o provedor falhar, com a latência até a falha. */
  onError?: (error: unknown, latencyMs: number) => Promise<void>;
}): Promise<LoopResult> {
  const messages: AiMessage[] = [...opts.request.messages];
  const responses: ChatResponse[] = [];
  let toolRounds = 0;

  for (;;) {
    const started = Date.now();
    let res: ChatResponse;
    try {
      res = await opts.provider.chat({ ...opts.request, messages });
    } catch (e) {
      await opts.onError?.(e, Date.now() - started);
      throw e;
    }
    responses.push(res);
    await opts.onResponse?.(res, Date.now() - started);

    const uses = toolUsesOf(res.content);
    if (res.stopReason !== "tool_use" || uses.length === 0) {
      return { finalText: finalTextOf(responses), stopReason: res.stopReason, responses, toolRounds, exhausted: false };
    }
    if (toolRounds >= opts.maxToolRounds) {
      return { finalText: finalTextOf(responses), stopReason: "other", responses, toolRounds, exhausted: true };
    }
    toolRounds++;

    const results: AiBlock[] = [];
    for (const use of uses) {
      let out: ToolExecution;
      try {
        out = await opts.executeTool(use);
      } catch (e) {
        out = { content: `Erro ao executar: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500), isError: true };
      }
      results.push({ type: "tool_result", tool_use_id: use.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "assistant", content: res.content }, { role: "user", content: results });
  }
}

/**
 * Tudo o que o modelo escreveu no turno, em ordem. O texto antes de uma ferramenta também vai:
 * é comum o modelo responder e depois chamar `salvar_lead`; mandar só o da última volta perdia a
 * resposta e enviava só o comentário final.
 */
function finalTextOf(responses: ChatResponse[]): string {
  return responses
    .map((r) => textOf(r.content).trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/**
 * Histórico → mensagens do modelo: junta mensagens seguidas do mesmo papel e descarta
 * respostas antes da primeira mensagem do cliente.
 */
export function toConversation(items: { role: "user" | "assistant"; text: string }[]): AiMessage[] {
  const out: { role: "user" | "assistant"; text: string }[] = [];
  for (const it of items) {
    const text = it.text.trim();
    if (!text) continue;
    if (out.length === 0 && it.role === "assistant") continue;
    const prev = out.at(-1);
    if (prev && prev.role === it.role) prev.text = `${prev.text}\n${text}`;
    else out.push({ role: it.role, text });
  }
  return out.map((m) => ({ role: m.role, content: m.text }));
}

/**
 * Põe o contexto do turno como `role: "system"` logo depois da última mensagem do cliente.
 * Regras da API: nunca `messages[0]`, sempre depois de uma mensagem `user`, e é a última da
 * lista ou vem seguida de `assistant` (o laço de ferramentas acrescenta depois dela).
 */
export function withTurnContext(messages: AiMessage[], context: string): AiMessage[] {
  if (messages.at(-1)?.role !== "user") throw new Error("O contexto do turno precisa vir depois de uma mensagem do cliente.");
  return [...messages, { role: "system", content: context }];
}

/** Devolve o motivo se alguma mensagem `system` estiver fora do lugar aceito pela API; senão, null. */
export function systemPlacementError(messages: AiMessage[]): string | null {
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role !== "system") continue;
    if (i === 0) return `messages.${i}: system não pode ser a primeira mensagem`;
    if (messages[i - 1]!.role !== "user") return `messages.${i}: system precisa vir depois de uma mensagem user`;
    const next = messages[i + 1];
    if (next && next.role !== "assistant") return `messages.${i}: system precisa ser a última ou vir seguida de assistant`;
  }
  return null;
}
