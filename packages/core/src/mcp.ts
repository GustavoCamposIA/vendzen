/**
 * Servidor MCP (Fase 17, ADR 0048): regras puras do protocolo (JSON-RPC 2.0 sobre HTTP, sem
 * sessão), a negociação de versão e o catálogo de ferramentas com a permissão de cada uma. Quem
 * executa é o web (`server/mcp/tools.ts`), pelos mesmos serviços e a mesma RLS da API REST.
 */
import { can, type OrgRole, type Permission } from "./rbac";

/** Versões do protocolo que o servidor fala (a primeira é a preferida). */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** A versão pedida pelo cliente, se a conhecemos; senão a mais nova nossa (o cliente decide se segue). */
export function negotiateMcpVersion(requested: unknown): string {
  return typeof requested === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[0];
}

export const JSONRPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export type JsonRpcId = string | number;
export type JsonRpcRequest = { jsonrpc: "2.0"; id?: JsonRpcId; method: string; params?: Record<string, unknown> };

/** Confere o formato de uma mensagem JSON-RPC. Lote (array) não: as versões atuais do MCP tiraram. */
export function parseJsonRpc(body: unknown): { ok: true; msg: JsonRpcRequest } | { ok: false; code: number; message: string; id: JsonRpcId | null } {
  if (Array.isArray(body)) return { ok: false, code: JSONRPC_ERRORS.invalidRequest, message: "Lote de mensagens não é aceito.", id: null };
  if (!body || typeof body !== "object") return { ok: false, code: JSONRPC_ERRORS.invalidRequest, message: "Mensagem JSON-RPC inválida.", id: null };
  const m = body as Record<string, unknown>;
  const id = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string" || !m.method) {
    return { ok: false, code: JSONRPC_ERRORS.invalidRequest, message: "Mensagem JSON-RPC inválida.", id };
  }
  if (m.params !== undefined && (typeof m.params !== "object" || m.params === null || Array.isArray(m.params))) {
    return { ok: false, code: JSONRPC_ERRORS.invalidParams, message: "params precisa ser um objeto.", id };
  }
  const msg: JsonRpcRequest = { jsonrpc: "2.0", method: m.method };
  if (id !== null) msg.id = id;
  if (m.params) msg.params = m.params as Record<string, unknown>;
  return { ok: true, msg };
}

export const jsonRpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });
export const jsonRpcError = (id: JsonRpcId | null, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0" as const,
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

// ============================================================================
// Ferramentas
// ============================================================================

type JsonSchema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };

export type McpToolSpec = {
  name: string;
  title: string;
  description: string;
  permission: Permission;
  readOnly: boolean;
  inputSchema: JsonSchema;
};

const uuid = (description: string) => ({ type: "string", format: "uuid", description });
const text = (description: string, maxLength = 200) => ({ type: "string", maxLength, description });
const limit = { type: "integer", minimum: 1, maximum: 50, description: "Quantos itens (padrão 20)." };
const obj = (properties: Record<string, unknown>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/**
 * O catálogo. Cada ferramenta tem a permissão do RBAC (a mesma da rota REST equivalente): o token
 * só vê e só chama o que o papel dele pode. Nomes em snake_case e em português, como as do agente.
 */
export const MCP_TOOLS = [
  {
    name: "buscar_contatos",
    title: "Buscar contatos",
    description: "Procura contatos por nome, telefone ou e-mail. Respeita a carteira de quem é dono do token.",
    permission: "contacts.read",
    readOnly: true,
    inputSchema: obj({ busca: text("Nome, telefone ou e-mail (vazio = mais recentes).", 100), limite: limit }),
  },
  {
    name: "ver_contato",
    title: "Ver contato",
    description: "Dados de um contato: telefones, empresas e leads. Nunca traz o CPF.",
    permission: "contacts.read",
    readOnly: true,
    inputSchema: obj({ contato_id: uuid("Id do contato.") }, ["contato_id"]),
  },
  {
    name: "criar_contato",
    title: "Criar contato",
    description: "Cria um contato. Telefone com DDD (ex.: 11 98765-4321).",
    permission: "contacts.write",
    readOnly: false,
    inputSchema: obj({ nome: text("Nome.", 200), telefone: text("Telefone com DDD.", 40), email: text("E-mail.", 254) }, ["nome"]),
  },
  {
    name: "listar_funis",
    title: "Listar funis",
    description: "Funis de vendas com as etapas (ids para criar ou mover leads).",
    permission: "leads.read",
    readOnly: true,
    inputSchema: obj({}),
  },
  {
    name: "listar_leads",
    title: "Listar leads",
    description: "Leads de um funil por etapa. Filtros: busca, situação (aberto, ganho, perdido, todos).",
    permission: "leads.read",
    readOnly: true,
    inputSchema: obj(
      { funil_id: uuid("Id do funil (de listar_funis)."), busca: text("Texto no título ou no contato.", 100), situacao: { type: "string", enum: ["open", "won", "lost", "all"] } },
      ["funil_id"],
    ),
  },
  {
    name: "ver_lead",
    title: "Ver lead",
    description: "Um lead com contato, linha do tempo, notas e tarefas.",
    permission: "leads.read",
    readOnly: true,
    inputSchema: obj({ lead_id: uuid("Id do lead.") }, ["lead_id"]),
  },
  {
    name: "criar_lead",
    title: "Criar lead",
    description: "Cria um lead para um contato existente num funil. Sem etapa, entra na primeira etapa aberta.",
    permission: "leads.write",
    readOnly: false,
    inputSchema: obj(
      {
        funil_id: uuid("Id do funil (de listar_funis)."),
        contato_id: uuid("Id do contato."),
        titulo: text("Título do lead.", 160),
        valor: text("Valor em reais, ex.: 1.500,00.", 30),
        etapa_id: uuid("Id da etapa (de listar_funis)."),
      },
      ["funil_id", "contato_id", "titulo"],
    ),
  },
  {
    name: "mover_lead",
    title: "Mover lead de etapa",
    description: "Leva o lead para outra etapa (vai para o topo da coluna). Etapa de perda exige o motivo (de listar_leads).",
    permission: "leads.write",
    readOnly: false,
    inputSchema: obj({ lead_id: uuid("Id do lead."), etapa_id: uuid("Etapa de destino."), motivo_perda_id: uuid("Motivo, se a etapa for de perda.") }, [
      "lead_id",
      "etapa_id",
    ]),
  },
  {
    name: "anotar_lead",
    title: "Anotar no lead",
    description: "Escreve uma nota interna no lead (o cliente não vê).",
    permission: "leads.write",
    readOnly: false,
    inputSchema: obj({ lead_id: uuid("Id do lead."), nota: text("Texto da nota.", 5000) }, ["lead_id", "nota"]),
  },
  {
    name: "listar_conversas",
    title: "Listar conversas",
    description: "Conversas do WhatsApp que o dono do token vê. Escopo: minhas, sem responsável ou todas.",
    permission: "inbox.read",
    readOnly: true,
    inputSchema: obj({
      escopo: { type: "string", enum: ["mine", "unassigned", "all"] },
      situacao: { type: "string", enum: ["open", "resolved", "all"] },
      busca: text("Nome ou telefone.", 100),
      limite: limit,
    }),
  },
  {
    name: "ler_conversa",
    title: "Ler conversa",
    description: "As últimas mensagens de uma conversa, em ordem.",
    permission: "inbox.read",
    readOnly: true,
    inputSchema: obj({ conversa_id: uuid("Id da conversa."), limite: limit }, ["conversa_id"]),
  },
  {
    name: "enviar_mensagem",
    title: "Enviar mensagem no WhatsApp",
    description: "Põe uma mensagem na fila da conversa (anti-ban e STOP valem). Use só quando a pessoa pediu para enviar.",
    permission: "inbox.reply",
    readOnly: false,
    inputSchema: obj({ conversa_id: uuid("Id da conversa."), texto: text("Texto da mensagem.", 4096) }, ["conversa_id", "texto"]),
  },
  {
    name: "listar_tarefas",
    title: "Listar tarefas",
    description: "Tarefas: minhas, todas ou sem responsável; abertas, feitas ou todas.",
    permission: "tasks.read",
    readOnly: true,
    inputSchema: obj({
      escopo: { type: "string", enum: ["mine", "all", "unassigned"] },
      situacao: { type: "string", enum: ["open", "done", "all"] },
      lead_id: uuid("Só as deste lead."),
      limite: limit,
    }),
  },
  {
    name: "criar_tarefa",
    title: "Criar tarefa",
    description: "Cria uma tarefa (ex.: ligar para o cliente amanhã às 10h). Data em ISO-8601 com fuso.",
    permission: "tasks.write",
    readOnly: false,
    inputSchema: obj(
      { titulo: text("O que fazer.", 160), prazo: text("Quando, ISO-8601 com fuso (ex.: 2026-12-15T10:00:00-03:00).", 40), lead_id: uuid("Lead ligado."), contato_id: uuid("Contato ligado.") },
      ["titulo"],
    ),
  },
  {
    name: "ver_agenda",
    title: "Ver agenda",
    description: "Reuniões marcadas nos próximos dias (padrão 7, até 31).",
    permission: "calendar.view",
    readOnly: true,
    inputSchema: obj({ dias: { type: "integer", minimum: 1, maximum: 31 } }),
  },
  {
    name: "ver_catalogo",
    title: "Ver catálogo",
    description: "Produtos e serviços com preço (só os ativos).",
    permission: "leads.read",
    readOnly: true,
    inputSchema: obj({}),
  },
  {
    name: "listar_propostas",
    title: "Listar propostas",
    description: "Propostas comerciais. Filtros: situação e contato.",
    permission: "leads.read",
    readOnly: true,
    inputSchema: obj({ situacao: { type: "string", enum: ["rascunho", "enviada", "aceita", "recusada", "expirada"] }, contato_id: uuid("Só as deste contato.") }),
  },
  {
    name: "resultados_do_mes",
    title: "Resultados do mês",
    description: "Os números do mês: contatos, conversas, reuniões, vendas e o que a IA fez. Mês no formato AAAA-MM (padrão: o atual).",
    permission: "reports.view",
    readOnly: true,
    inputSchema: obj({ mes: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" } }),
  },
] as const satisfies readonly McpToolSpec[];

export type McpToolName = (typeof MCP_TOOLS)[number]["name"];

/** Ferramentas que este papel pode usar (a lista do `tools/list`). */
export function mcpToolsFor(role: OrgRole): McpToolSpec[] {
  return MCP_TOOLS.filter((t) => can(role, t.permission as Permission));
}

/** Como a ferramenta aparece no `tools/list`. */
export function mcpToolListing(t: McpToolSpec) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: t.name === "enviar_mensagem" },
  };
}

/** Resultado de `tools/call`: texto JSON (todo cliente lê) + `structuredContent` (objeto). */
export function mcpToolResult(data: unknown, isError = false) {
  const structured = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { resultado: data };
  return { content: [{ type: "text" as const, text: JSON.stringify(structured, null, 2) }], structuredContent: structured, isError };
}

/** Erro da ferramenta (vai como resultado, para o modelo ler e corrigir; não como erro do protocolo). */
export function mcpToolError(message: string, details?: unknown) {
  const body = details === undefined ? { erro: message } : { erro: message, detalhes: details };
  return { content: [{ type: "text" as const, text: JSON.stringify(body) }], isError: true };
}

export const MCP_SERVER_INSTRUCTIONS =
  "CRM de vendas com WhatsApp. Cada ferramenta obedece às permissões do token (o mesmo papel da pessoa que o criou, ou menor). " +
  "Ids são UUID: pegue-os nas ferramentas de listar/buscar antes de ver ou mudar algo. Dinheiro em reais. " +
  "enviar_mensagem manda WhatsApp de verdade para o cliente: só use quando a pessoa pedir.";
