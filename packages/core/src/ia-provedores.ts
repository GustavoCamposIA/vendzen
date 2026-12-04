import { z } from "zod";

/**
 * Provedores de IA (ADR 0028): cada opção da tela é um "preset" com protocolo, endereço, capacidades
 * e catálogo de modelos. Dados puros, usados pela tela, pelo worker e por `@vendzen/ai`.
 */

/** Protocolo falado pelo provedor: Messages (Anthropic) ou Chat Completions (OpenAI). */
export type AiProtocol = "anthropic" | "openai";
export const AI_PROTOCOLS = ["anthropic", "openai"] as const;

/** Valor gravado em `ai_provider_credentials.provider` (enum `ai_provider`). */
export type AiProviderValue = "anthropic" | "aisa" | "openai" | "gemini" | "custom" | "fake";

export type AiCapabilities = {
  /** Ferramenta com `strict: true` (schema exato). */
  strictTools: boolean;
  /** Aceita o "esforço" do agente (`output_config.effort` / `reasoning_effort`). */
  effort: boolean;
  /** Nome do limite de tokens da resposta no Chat Completions. */
  maxTokensParam: "max_completion_tokens" | "max_tokens";
  /** Lê imagem (leitura de mídia do cliente). */
  images: boolean;
  /** Lê PDF. */
  pdf: boolean;
  /** Aceita mensagem `system` no meio da conversa (contexto do turno). Sem isso, vai para o início. */
  systemAnywhere: boolean;
  /** Cache do prompt com `cache_control` (só Anthropic). */
  promptCache: boolean;
};

export type AiModelOption = { id: string; label: string };

export type AiPreset = {
  id: AiPresetId;
  label: string;
  /** Texto curto que a tela mostra embaixo da opção. */
  hint: string;
  provider: Exclude<AiProviderValue, "fake">;
  protocol: AiProtocol;
  /** Endereço fixo. `null` = digitado pela empresa (personalizado). */
  baseUrl: string | null;
  caps: AiCapabilities;
  /** Catálogo da tela. Vazio = a lista vem do provedor (`model_ids`, gravado ao conferir a chave). */
  models: AiModelOption[];
  defaultModel: string | null;
  /** Modelo com visão mais barato, para ler imagem/PDF. `null` = o da conversa. */
  mediaModel: string | null;
  /** Modelo da chamada mínima ao conferir a chave (detecta conta sem crédito). `null` = só lista os modelos. */
  probeModel: string | null;
  /** O gasto entra no orçamento (há preço em `ai_pricing`). */
  measured: boolean;
  /** A mesma chave também liga embeddings e transcrição (só OpenAI). */
  alsoEmbeddings: boolean;
};

const ANTHROPIC_CAPS: AiCapabilities = {
  strictTools: true,
  effort: true,
  maxTokensParam: "max_tokens",
  images: true,
  pdf: true,
  systemAnywhere: true,
  promptCache: true,
};

/** Capacidades mínimas: o que quase todo compatível aceita. */
const MINIMAL_OPENAI_CAPS: AiCapabilities = {
  strictTools: false,
  effort: false,
  maxTokensParam: "max_tokens",
  images: true,
  pdf: false,
  systemAnywhere: false,
  promptCache: false,
};

const CLAUDE_MODELS: AiModelOption[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (recomendado)" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (mais capaz, 2× o custo)" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (mais barato, mais simples)" },
];

export const AI_PRESET_IDS = [
  "anthropic",
  "aisa",
  "openai",
  "gemini",
  "openrouter",
  "deepseek",
  "groq",
  "mistral",
  "xai",
  "custom_openai",
  "custom_anthropic",
] as const;
export type AiPresetId = (typeof AI_PRESET_IDS)[number];

export const AI_PRESETS: Record<AiPresetId, AiPreset> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    hint: "Chave de console.anthropic.com.",
    provider: "anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    caps: ANTHROPIC_CAPS,
    models: CLAUDE_MODELS,
    defaultModel: "claude-sonnet-5-5",
    mediaModel: "claude-haiku-5-5",
    probeModel: "claude-haiku-5-5",
    measured: true,
    alsoEmbeddings: false,
  },
  aisa: {
    id: "aisa",
    label: "AIsa (Claude via AIsa)",
    hint: "Intermediário com os mesmos modelos Claude. As conversas passam pelo AIsa antes da Anthropic.",
    provider: "aisa",
    protocol: "anthropic",
    baseUrl: "https://api.aisa.one",
    caps: ANTHROPIC_CAPS,
    models: CLAUDE_MODELS,
    defaultModel: "claude-sonnet-5-5",
    mediaModel: "claude-haiku-5-5",
    probeModel: "claude-haiku-5-5",
    measured: true,
    alsoEmbeddings: false,
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    hint: "Chave de platform.openai.com. Serve para a conversa e também para a busca na base e a transcrição de áudio.",
    provider: "openai",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    caps: { strictTools: true, effort: true, maxTokensParam: "max_completion_tokens", images: true, pdf: true, systemAnywhere: true, promptCache: false },
    models: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (recomendado)" },
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (mais capaz, 4× o custo)" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra (metade do custo)" },
      { id: "gpt-6-luna", label: "GPT-6 Luna (mais barato, mais simples)" },
    ],
    defaultModel: "gpt-6.2-sol",
    mediaModel: "gpt-6-luna",
    probeModel: "gpt-6-luna",
    measured: true,
    alsoEmbeddings: true,
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    hint: "Chave do Google AI Studio (aistudio.google.com).",
    provider: "gemini",
    protocol: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    caps: { ...MINIMAL_OPENAI_CAPS, effort: true },
    models: [
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (recomendado)" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon (mais capaz, 2× o custo)" },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon (o mais capaz, 2,7× o custo)" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (metade do custo)" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (mais barato, mais simples)" },
    ],
    defaultModel: "gemini-4-hydrogen",
    mediaModel: "gemini-3.5-flash-lite",
    probeModel: "gemini-3.5-flash-lite",
    measured: true,
    alsoEmbeddings: false,
  },
  openrouter: intermediary("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "Vários modelos com uma chave só (openrouter.ai).", true),
  deepseek: intermediary("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "Chave de platform.deepseek.com.", false),
  groq: intermediary("groq", "Groq", "https://api.groq.com/openai/v1", "Chave de console.groq.com.", false),
  mistral: intermediary("mistral", "Mistral", "https://api.mistral.ai/v1", "Chave de console.mistral.ai.", true),
  xai: intermediary("xai", "xAI (Grok)", "https://api.x.ai/v1", "Chave de console.x.ai.", true),
  custom_openai: {
    id: "custom_openai",
    label: "Personalizado (compatível com OpenAI)",
    hint: "Qualquer serviço que aceite o formato da OpenAI (/chat/completions). Informe o endereço https da API.",
    provider: "custom",
    protocol: "openai",
    baseUrl: null,
    caps: MINIMAL_OPENAI_CAPS,
    models: [],
    defaultModel: null,
    mediaModel: null,
    probeModel: null,
    measured: false,
    alsoEmbeddings: false,
  },
  custom_anthropic: {
    id: "custom_anthropic",
    label: "Personalizado (compatível com Anthropic)",
    hint: "Qualquer serviço que aceite o formato da Anthropic (/v1/messages). Informe o endereço https da API.",
    provider: "custom",
    protocol: "anthropic",
    baseUrl: null,
    caps: { ...ANTHROPIC_CAPS, strictTools: false, effort: false, pdf: false, systemAnywhere: false },
    models: [],
    defaultModel: null,
    mediaModel: null,
    probeModel: null,
    measured: false,
    alsoEmbeddings: false,
  },
};

function intermediary(id: AiPresetId, label: string, baseUrl: string, hint: string, images: boolean): AiPreset {
  return {
    id,
    label,
    hint: `${hint} O gasto não é medido pelo Vendzen.`,
    provider: "custom",
    protocol: "openai",
    baseUrl,
    caps: { ...MINIMAL_OPENAI_CAPS, images },
    models: [],
    defaultModel: null,
    mediaModel: null,
    probeModel: null,
    measured: false,
    alsoEmbeddings: false,
  };
}

/** Configuração gravada na credencial (colunas de `ai_provider_credentials`). */
export type AiCredentialConfig = {
  provider: AiProviderValue;
  preset?: string | null;
  base_url?: string | null;
  api_protocol?: AiProtocol | null;
};

/** Preset de uma credencial gravada. `fake` não tem preset (provedor de testes). */
export function presetOf(cred: AiCredentialConfig): AiPreset | null {
  switch (cred.provider) {
    case "fake":
      return null;
    case "custom": {
      const known = cred.preset && cred.preset in AI_PRESETS ? AI_PRESETS[cred.preset as AiPresetId] : null;
      if (known && known.provider === "custom" && known.baseUrl) return known;
      return cred.api_protocol === "anthropic" ? AI_PRESETS.custom_anthropic : AI_PRESETS.custom_openai;
    }
    default:
      return AI_PRESETS[cred.provider];
  }
}

/** Endereço efetivo da credencial (fixo do preset ou o digitado). */
export function baseUrlOf(cred: AiCredentialConfig): string | null {
  const preset = presetOf(cred);
  return preset?.baseUrl ?? cred.base_url ?? null;
}

/** Nome para mensagens e telas: "OpenRouter", "Personalizado (api.exemplo.com)". */
export function providerLabelOf(cred: AiCredentialConfig): string {
  if (cred.provider === "fake") return "Provedor de teste";
  const preset = presetOf(cred)!;
  if (preset.baseUrl) return preset.label;
  try {
    return `Personalizado (${new URL(cred.base_url ?? "").hostname})`;
  } catch {
    return "Personalizado";
  }
}

/** Modelos para a tela do agente: catálogo do preset ou a lista devolvida pelo provedor. */
export function modelOptionsOf(cred: AiCredentialConfig & { model_ids?: string[] | null }): AiModelOption[] {
  const preset = presetOf(cred);
  if (!preset) return [{ id: "fake", label: "Provedor de teste" }];
  if (preset.models.length) return preset.models;
  return (cred.model_ids ?? []).map((id) => ({ id, label: id }));
}

/** O modelo pertence ao provedor? (aviso na tela do agente; `null` = não dá para saber). */
export function modelFitsProvider(model: string, cred: AiCredentialConfig & { model_ids?: string[] | null }): boolean | null {
  if (cred.provider === "fake") return true;
  const options = modelOptionsOf(cred);
  if (!options.length) return null;
  const preset = presetOf(cred)!;
  // Catálogo fixo é só sugestão: o provedor pode ter mais modelos. Fora dele e com outro prefixo = suspeito.
  if (preset.models.length) {
    if (options.some((m) => m.id === model)) return true;
    const family = (id: string) => id.split(/[-.]/)[0];
    return options.some((m) => family(m.id) === family(model)) ? null : false;
  }
  return options.some((m) => m.id === model);
}

// ============================================================================
// Endereço do personalizado (ADR 0028): só https, sem usuário/senha, nunca interno
// ============================================================================

/** Confere a forma do endereço (sem DNS). O servidor ainda resolve o nome e recusa IP interno. */
export const customBaseUrlSchema = z
  .string()
  .trim()
  .max(300, "Endereço longo demais.")
  .transform((v, ctx) => {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      ctx.addIssue({ code: "custom", message: "Endereço inválido. Exemplo: https://api.exemplo.com/v1" });
      return z.NEVER;
    }
    if (url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "Use um endereço https://." });
      return z.NEVER;
    }
    if (url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "Endereço com usuário e senha não é aceito: a chave vai no campo próprio." });
      return z.NEVER;
    }
    if (url.search || url.hash) {
      ctx.addIssue({ code: "custom", message: "Informe só o endereço base, sem ? nem #." });
      return z.NEVER;
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !host.includes(":")) {
      ctx.addIssue({ code: "custom", message: "Endereço interno não é aceito: use um endereço público." });
      return z.NEVER;
    }
    // Sem barra no fim: o SDK acrescenta /chat/completions ou /v1/messages.
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  });

export const aiCredentialInputSchema = z
  .object({
    preset: z.enum(AI_PRESET_IDS).default("anthropic"),
    name: z.string().trim().min(1, "Dê um nome à chave.").max(80).default("Chave principal"),
    api_key: z
      .string()
      .trim()
      .min(8, "Chave curta demais.")
      .max(400)
      .regex(/^\S+$/, "A chave não tem espaços."),
    base_url: z.string().optional(),
  })
  .transform((v, ctx) => {
    const preset = AI_PRESETS[v.preset];
    let base_url: string | null = null;
    if (preset.provider === "custom") {
      if (preset.baseUrl) base_url = preset.baseUrl.replace(/\/+$/, "");
      else {
        const parsed = customBaseUrlSchema.safeParse(v.base_url ?? "");
        if (!parsed.success || !v.base_url?.trim()) {
          ctx.addIssue({ code: "custom", path: ["base_url"], message: parsed.success ? "Informe o endereço da API." : parsed.error.issues[0]!.message });
          return z.NEVER;
        }
        base_url = parsed.data;
      }
    }
    return {
      provider: preset.provider,
      preset: preset.provider === "custom" ? (preset.baseUrl ? preset.id : "outro") : null,
      base_url,
      api_protocol: preset.provider === "custom" ? preset.protocol : null,
      name: v.name,
      api_key: v.api_key,
    };
  });
export type AiCredentialInput = z.infer<typeof aiCredentialInputSchema>;
