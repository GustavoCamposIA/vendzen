import { systemPlacementError } from "./loop";
import { ProviderError, textOf, type AiBlock, type AiMessage, type ChatRequest, type ChatResponse, type LlmProvider } from "./types";

/**
 * Provedor falso e determinístico, para testes, seed e desenvolvimento sem chave (ADR 0016).
 * Recusado em produção. Regras, pela última mensagem do cliente:
 * - "humano" / "atendente" → ferramenta `transferir_para_humano`;
 * - "meu nome é X" → `atualizar_contato` com o nome;
 * - "agendar" / "orçamento" / "avaliação" → `salvar_lead`;
 * - "cpf" → resposta com um CPF (para o guardrail barrar);
 * - "[falha]" → erro do provedor que vale tentar de novo;
 * - "[auth]" → chave recusada;
 * - "[credito]" → conta sem crédito;
 * - imagem/PDF na mensagem → descrição fixa (leitura de mídia);
 * - "[buscar] termo" → ferramenta `buscar_conhecimento`;
 * - "[encerrar]" → `encerrar_follow_up` (passo de follow-up escrito pela IA);
 * - "[horarios]" → `ver_horarios`; "[marcar] <ISO>" → `agendar_reuniao` nesse horário;
 *   "[remarcar] <ISO>" → `remarcar_reuniao` (Fase 8d);
 * - "[passar] Nome" → `transferir_para_agente` para esse colega (Fase 11a);
 * - "[lembrar] fato" → `lembrar` com o fato (Fase 13);
 * - "[catalogo] busca" → `ver_catalogo` com a busca (Fase 14);
 * - leitura de sentimento (Fase 13): "[irritado]" / "[negativo]" no que o cliente disse → esse
 *   sentimento; "[sentimento-quebrado]" → resposta fora do JSON; senão → neutro;
 * - pedido da triagem (Fase 11b): "[rota] Nome" → escolhe esse agente; "[rota-quebrada]" → resposta
 *   fora do JSON; "[triagem-falha]" → erro do provedor; senão → "ainda não dá para saber";
 * - contexto "Você acabou de receber esta conversa" → "Oi! Aqui é <agente>, continuo daqui.";
 * - contexto com trechos da base → responde com o primeiro trecho;
 * - senão, eco.
 * Depois de um resultado de ferramenta, devolve um texto final fixo.
 */

export const FAKE_USAGE = { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;

export function createFakeProvider(): LlmProvider {
  // VENDZEN_ALLOW_FAKE_AI=1 só no E2E (playwright.config.ts), que roda a build de produção.
  if (process.env.NODE_ENV === "production" && process.env.VENDZEN_ALLOW_FAKE_AI !== "1") {
    throw new ProviderError("auth", "O provedor de teste não roda em produção.", false);
  }
  let seq = 0;
  const id = () => `fake_tool_${++seq}`;

  return {
    name: "fake",

    async verify() {
      return { modelIds: ["fake"] };
    },

    async chat(req: ChatRequest): Promise<ChatResponse> {
      // Mesma regra da API real: `system` fora do lugar é recusado (400).
      const placement = systemPlacementError(req.messages);
      if (placement) throw new ProviderError("bad_request", `Pedido recusado (simulação): ${placement}`, false, 400);
      const last = req.messages.filter((m) => m.role !== "system").at(-1);
      const toolNames = new Set(req.tools.map((t) => t.name));
      const respond = (content: AiBlock[], stop: ChatResponse["stopReason"]): ChatResponse => ({
        content,
        stopReason: stop,
        usage: { ...FAKE_USAGE },
        requestId: `fake_req_${Date.now()}`,
        model: req.model,
      });

      // Depois de executar ferramentas: texto final conforme a ferramenta.
      if (last && last.role === "user" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result")) {
        const prev = req.messages.filter((m) => m.role === "assistant").at(-1);
        const used = prev && Array.isArray(prev.content) ? prev.content.find((b) => b.type === "tool_use") : undefined;
        const name = used && used.type === "tool_use" ? used.name : "";
        const result = last.content.find((b) => b.type === "tool_result");
        const found = result && result.type === "tool_result" ? result.content : "";
        const failed = result && result.type === "tool_result" ? Boolean(result.is_error) : false;
        const text =
          name === "ver_horarios"
            ? `Tenho estes horários: ${found.split("\n")[1] ?? ""}`
            : name === "agendar_reuniao"
            ? failed
              ? "Esse horário não deu. Posso ver outros para você?"
              : "Prontinho, reunião marcada! A confirmação chega em instantes."
            : name === "remarcar_reuniao"
            ? failed
              ? "Não consegui mudar para esse horário. Posso ver outros?"
              : "Pronto, reunião remarcada! A nova confirmação chega em instantes."
            : name === "buscar_conhecimento"
            ? `Encontrei na base: ${found.slice(0, 300)}`
            : name === "transferir_para_humano"
            ? "Certo! Vou chamar uma pessoa da equipe para continuar com você."
            : name === "transferir_para_agente"
            ? failed
              ? "Desculpe, não consegui passar agora."
              : "Vou te passar para um colega."
            : name === "atualizar_contato"
              ? "Prazer! Anotei seu nome. Como posso ajudar?"
              : name === "salvar_lead"
                ? "Perfeito, registrei seu interesse. Em breve confirmamos os detalhes."
                : "Feito.";
        return respond([{ type: "text", text }], "end_turn");
      }

      const said = userText(req.messages).toLowerCase();

      const media = last && Array.isArray(last.content) ? last.content.find((b) => b.type === "image" || b.type === "document") : undefined;
      if (media) {
        const text = media.type === "image" ? "Descrição de teste: uma imagem enviada pelo cliente." : "Conteúdo de teste do documento enviado pelo cliente.";
        return respond([{ type: "text", text }], "end_turn");
      }

      // Triagem (Fase 11b): devolve o JSON da decisão, sem conversar.
      if (req.system.join("\n").includes("Você é a triagem de atendimento")) {
        if (said.includes("[triagem-falha]")) throw new ProviderError("overloaded", "Falha simulada da triagem.", true, 529);
        if (said.includes("[rota-quebrada]")) return respond([{ type: "text", text: "Acho que é com vendas." }], "end_turn");
        const route = /\[rota\]\s*([^\n[]+)/i.exec(userText(req.messages));
        const verdict = route
          ? { agente: route[1]!.trim(), motivo: `Assunto de ${route[1]!.trim()}`, certeza: "alta" }
          : { agente: null, motivo: "Ainda não dá para saber o assunto.", certeza: "baixa" };
        return respond([{ type: "text", text: JSON.stringify(verdict) }], "end_turn");
      }

      // Sentimento (Fase 13): devolve o JSON da leitura, sem conversar.
      if (req.system.join("\n").includes("diz como o CLIENTE está se sentindo")) {
        if (said.includes("[sentimento-quebrado]")) return respond([{ type: "text", text: "Parece tranquilo." }], "end_turn");
        const sentimento = said.includes("[irritado]") ? "irritado" : said.includes("[negativo]") ? "negativo" : "neutro";
        return respond([{ type: "text", text: JSON.stringify({ sentimento, motivo: `Leitura de teste: ${sentimento}` }) }], "end_turn");
      }

      if (said.includes("[falha]")) throw new ProviderError("overloaded", "Falha simulada do provedor de teste.", true, 529);
      if (said.includes("[auth]")) throw new ProviderError("auth", "Chave recusada (simulação).", false, 401);
      if (said.includes("[credito]")) throw new ProviderError("billing", "Sem crédito na conta (simulação).", false, 402);

      // Quem acabou de receber a conversa de um colega se apresenta (antes das outras regras).
      const sysText = req.messages
        .filter((m) => m.role === "system")
        .map((m) => (typeof m.content === "string" ? m.content : textOf(m.content)))
        .join("\n");
      if (sysText.includes("Você acabou de receber esta conversa")) {
        const me = /agente "([^"]+)"/.exec(req.system.join("\n"))?.[1] ?? "o colega";
        return respond([{ type: "text", text: `Oi! Aqui é ${me}, continuo daqui.` }], "end_turn");
      }

      const fact = /\[lembrar\]\s*(.+)/.exec(userText(req.messages));
      if (fact && toolNames.has("lembrar")) {
        return respond([{ type: "tool_use", id: id(), name: "lembrar", input: { fato: fact[1]!.trim() } }], "tool_use");
      }

      const catalog = /\[catalogo\]\s*(.*)/.exec(userText(req.messages));
      if (catalog && toolNames.has("ver_catalogo")) {
        return respond([{ type: "tool_use", id: id(), name: "ver_catalogo", input: { busca: catalog[1]!.trim() || null } }], "tool_use");
      }

      const pass = /\[passar\]\s*(.+)/.exec(userText(req.messages));
      if (pass && toolNames.has("transferir_para_agente")) {
        return respond(
          [{ type: "tool_use", id: id(), name: "transferir_para_agente", input: { agente: pass[1]!.trim(), motivo: "Assunto do colega", resumo: said.slice(0, 200) } }],
          "tool_use",
        );
      }

      if (/\b(humano|atendente|pessoa de verdade)\b/.test(said) && toolNames.has("transferir_para_humano")) {
        return respond(
          // Sem texto antes da ferramenta: o turno envia tudo o que o modelo escreve (loop.ts).
          [{ type: "tool_use", id: id(), name: "transferir_para_humano", input: { motivo: "Cliente pediu atendimento humano", resumo: said.slice(0, 200) } }],
          "tool_use",
        );
      }

      if (said.includes("[encerrar]") && toolNames.has("encerrar_follow_up")) {
        return respond([{ type: "tool_use", id: id(), name: "encerrar_follow_up", input: { motivo: "O cliente pediu para esperar." } }], "tool_use");
      }

      const name = /meu nome (?:é|e)\s+([a-zà-ú]+(?:\s+[a-zà-ú]+)?)/i.exec(userText(req.messages));
      if (name && toolNames.has("atualizar_contato")) {
        return respond(
          [{ type: "tool_use", id: id(), name: "atualizar_contato", input: { nome: capitalize(name[1]!), email: null } }],
          "tool_use",
        );
      }

      if (/\b(agendar|orçamento|orcamento|avaliação|avaliacao)\b/.test(said) && toolNames.has("salvar_lead")) {
        return respond(
          [
            {
              type: "tool_use",
              id: id(),
              name: "salvar_lead",
              input: { titulo: "Interesse via WhatsApp", funil: null, etapa: null, valor_centavos: null, observacao: said.slice(0, 200) },
            },
          ],
          "tool_use",
        );
      }

      if (said.includes("[horarios]") && toolNames.has("ver_horarios")) {
        return respond([{ type: "tool_use", id: id(), name: "ver_horarios", input: { a_partir_de: null } }], "tool_use");
      }
      const moveTo = /\[remarcar\]\s*(\S+)/.exec(userText(req.messages));
      if (moveTo && toolNames.has("remarcar_reuniao")) {
        return respond([{ type: "tool_use", id: id(), name: "remarcar_reuniao", input: { horario: moveTo[1]! } }], "tool_use");
      }
      const slot = /\[marcar\]\s*(\S+)/.exec(userText(req.messages));
      if (slot && toolNames.has("agendar_reuniao")) {
        return respond(
          [{ type: "tool_use", id: id(), name: "agendar_reuniao", input: { horario: slot[1]!, nome: "Ana Paula", email: "ana@exemplo.test" } }],
          "tool_use",
        );
      }

      const search = /\[buscar\]\s*(.+)/.exec(said);
      if (search && toolNames.has("buscar_conhecimento")) {
        return respond([{ type: "tool_use", id: id(), name: "buscar_conhecimento", input: { consulta: search[1]!.slice(0, 300) } }], "tool_use");
      }

      const context = req.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : textOf(m.content))).join("\n");
      const snippet = /\[1\] [^\n]+\n([\s\S]+?)(?:\n\n\[2\]|$)/.exec(context);
      if (snippet && !said.includes("cpf")) {
        const answer = /Resposta: (.+)/.exec(snippet[1]!)?.[1] ?? snippet[1]!;
        return respond([{ type: "text", text: `Pela nossa base: ${answer.trim().slice(0, 300)}` }], "end_turn");
      }

      if (said.includes("cpf")) {
        return respond([{ type: "text", text: "Claro, o CPF cadastrado é 123.456.789-09." }], "end_turn");
      }

      return respond([{ type: "text", text: `Olá! Sou o assistente de teste. Você disse: ${userText(req.messages).slice(0, 300)}` }], "end_turn");
    },
  };
}

/** Texto das mensagens do cliente desde a última resposta do assistente. */
function userText(messages: AiMessage[]): string {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "assistant") break;
    if (m.role !== "user") continue;
    out.unshift(typeof m.content === "string" ? m.content : textOf(m.content));
  }
  return out.join("\n").trim();
}

function capitalize(s: string): string {
  return s
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}
