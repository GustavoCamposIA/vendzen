import { describe, expect, it } from "vitest";
import { runToolLoop } from "./loop";
import type { AiBlock, ChatResponse, LlmProvider, StopReason } from "./types";

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reply = (content: AiBlock[], stopReason: StopReason): ChatResponse => ({ content, stopReason, usage, requestId: null, model: "teste" });

/** Provedor que devolve as respostas na ordem dada. */
function scripted(responses: ChatResponse[]): LlmProvider {
  let i = 0;
  return { chat: async () => responses[i++]! } as unknown as LlmProvider;
}

describe("runToolLoop: texto enviado", () => {
  it("manda o texto escrito antes da ferramenta junto com o de depois", async () => {
    const provider = scripted([
      reply(
        [
          { type: "text", text: "Oi, Maria! Aqui está o link: https://calendly.com/x" },
          { type: "tool_use", id: "t1", name: "salvar_lead", input: {} },
        ],
        "tool_use",
      ),
      reply([{ type: "text", text: "Qualquer dúvida, me chama." }], "end_turn"),
    ]);
    const loop = await runToolLoop({
      provider,
      request: { model: "teste", system: [], messages: [{ role: "user", content: "oi" }], tools: [], effort: "low", maxTokens: 100 },
      maxToolRounds: 3,
      executeTool: async () => ({ content: "ok" }),
    });
    expect(loop.finalText).toBe("Oi, Maria! Aqui está o link: https://calendly.com/x\n\nQualquer dúvida, me chama.");
    expect(loop.toolRounds).toBe(1);
  });

  it("só a ferramenta e nada depois: fica vazio", async () => {
    const provider = scripted([
      reply([{ type: "tool_use", id: "t1", name: "transferir_para_humano", input: {} }], "tool_use"),
      reply([], "end_turn"),
    ]);
    const loop = await runToolLoop({
      provider,
      request: { model: "teste", system: [], messages: [{ role: "user", content: "oi" }], tools: [], effort: "low", maxTokens: 100 },
      maxToolRounds: 3,
      executeTool: async () => ({ content: "ok" }),
    });
    expect(loop.finalText).toBe("");
  });
});
