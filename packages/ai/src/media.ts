import { textOf, type AiBlock, type ChatResponse, type LlmProvider } from "./types";

/**
 * Leitura de imagem e PDF do cliente (Fase 4b): uma chamada sem ferramentas que devolve o
 * texto/descrição para `messages.derived_text`. Usa a chave de conversa da empresa.
 */

const MEDIA_READING_RULES = `Você lê arquivos que um cliente mandou pelo WhatsApp para uma empresa, para que o atendente (pessoa ou IA) entenda sem abrir o arquivo.
- Imagem: descreva em português o que aparece, em até 5 frases, e transcreva todo texto legível (preços, nomes, datas, códigos).
- PDF: transcreva o conteúdo relevante em texto corrido, mantendo números, valores e datas. Se for longo, resuma o que não couber.
- Nunca repita CPF, número de cartão ou senha que aparecerem: escreva [dado sensível].
- Não converse com o cliente nem dê opinião: só o conteúdo.`;

export type MediaToRead =
  | { kind: "image"; mediaType: Extract<AiBlock, { type: "image" }>["mediaType"]; data: string }
  | { kind: "document"; mediaType: "application/pdf"; data: string };

export const READABLE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;

export async function readMedia(
  provider: LlmProvider,
  model: string,
  media: MediaToRead,
): Promise<{ text: string; response: ChatResponse }> {
  const block: AiBlock =
    media.kind === "image"
      ? { type: "image", mediaType: media.mediaType, data: media.data }
      : { type: "document", mediaType: media.mediaType, data: media.data };
  const response = await provider.chat({
    model,
    system: [MEDIA_READING_RULES],
    messages: [
      {
        role: "user",
        content: [block, { type: "text", text: media.kind === "image" ? "Descreva esta imagem." : "Transcreva este documento." }],
      },
    ],
    tools: [],
    effort: "low",
    maxTokens: 2000,
  });
  return { text: textOf(response.content).slice(0, 12000), response };
}
