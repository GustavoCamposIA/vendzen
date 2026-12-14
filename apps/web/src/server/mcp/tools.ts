import "server-only";
import { z } from "zod";
import { AppError, can, MCP_TOOLS, parseMoneyToCents, resultsRates, uuidSchema, type McpToolName, type Permission } from "@vendzen/core";
import type { RequestCtx } from "../context";
import { db } from "../context";
import { listBookings } from "../services/agenda";
import { createContact, getContact, listContacts } from "../services/contacts";
import { listConversations, listMessages, sendMessage } from "../services/conversations";
import { addLeadNote, createLead, getLead, moveLead } from "../services/leads";
import { getBoard, listPipelines } from "../services/pipelines";
import { listCatalog, listProposals } from "../services/proposals";
import { getResults } from "../services/results";
import { createTask, listTasks } from "../services/tasks";

/**
 * Execução das ferramentas MCP (Fase 17, ADR 0048): cada uma chama o mesmo serviço da rota REST,
 * com o `ctx` do token (papel já limitado pelo teto do token, RLS da carteira). Só traduz os
 * argumentos em português para o que o serviço espera e enxuga a resposta.
 */

const limit = z.coerce.number().int().min(1).max(50).default(20);
const optUuid = uuidSchema.optional();

const ARGS = {
  buscar_contatos: z.object({ busca: z.string().max(100).optional(), limite: limit }),
  ver_contato: z.object({ contato_id: uuidSchema }),
  criar_contato: z.object({ nome: z.string(), telefone: z.string().optional(), email: z.string().optional() }),
  listar_funis: z.object({}),
  listar_leads: z.object({ funil_id: uuidSchema, busca: z.string().max(100).optional(), situacao: z.enum(["open", "won", "lost", "all"]).optional() }),
  ver_lead: z.object({ lead_id: uuidSchema }),
  criar_lead: z.object({ funil_id: uuidSchema, contato_id: uuidSchema, titulo: z.string(), valor: z.string().optional(), etapa_id: optUuid }),
  mover_lead: z.object({ lead_id: uuidSchema, etapa_id: uuidSchema, motivo_perda_id: optUuid }),
  anotar_lead: z.object({ lead_id: uuidSchema, nota: z.string() }),
  listar_conversas: z.object({
    escopo: z.enum(["mine", "unassigned", "all"]).optional(),
    situacao: z.enum(["open", "resolved", "all"]).optional(),
    busca: z.string().max(100).optional(),
    limite: limit,
  }),
  ler_conversa: z.object({ conversa_id: uuidSchema, limite: limit }),
  enviar_mensagem: z.object({ conversa_id: uuidSchema, texto: z.string().min(1, "Escreva a mensagem.") }),
  listar_tarefas: z.object({ escopo: z.enum(["mine", "all", "unassigned"]).optional(), situacao: z.enum(["open", "done", "all"]).optional(), lead_id: optUuid, limite: limit }),
  criar_tarefa: z.object({ titulo: z.string(), prazo: z.string().optional(), lead_id: optUuid, contato_id: optUuid }),
  ver_agenda: z.object({ dias: z.coerce.number().int().min(1).max(31).default(7) }),
  ver_catalogo: z.object({}),
  listar_propostas: z.object({ situacao: z.enum(["rascunho", "enviada", "aceita", "recusada", "expirada"]).optional(), contato_id: optUuid }),
  resultados_do_mes: z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }),
} satisfies Record<McpToolName, z.ZodType>;

type Args<N extends McpToolName> = z.infer<(typeof ARGS)[N]>;
type Runner<N extends McpToolName> = (ctx: RequestCtx, a: Args<N>) => Promise<unknown>;

const RUN: { [N in McpToolName]: Runner<N> } = {
  buscar_contatos: async (ctx, a) => {
    const { items } = await listContacts(ctx, { q: a.busca || undefined, limit: a.limite });
    return { contatos: items.map((c) => ({ id: c.id, nome: c.name, telefone: c.phone_e164, email: c.email, tags: c.tags })) };
  },
  ver_contato: async (ctx, a) => {
    const c = await getContact(ctx, a.contato_id);
    return { ...c.contact, tem_cpf: c.hasCpf, telefones: c.phones, empresas: c.companies, leads: c.leads };
  },
  criar_contato: async (ctx, a) => createContact(ctx, { name: a.nome, phone: a.telefone || undefined, email: a.email || undefined }, "api"),
  listar_funis: async (ctx) => {
    const pipelines = await listPipelines(ctx);
    const stages = await db(ctx, (trx) =>
      trx
        .selectFrom("stages")
        .select(["id", "pipeline_id", "name", "position", "is_won", "is_lost"])
        .where("organization_id", "=", ctx.orgId)
        .orderBy("position")
        .execute(),
    );
    return {
      funis: pipelines.map((p) => ({
        id: p.id,
        nome: p.name,
        padrao: p.is_default,
        etapas: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, nome: s.name, ganho: s.is_won, perda: s.is_lost })),
      })),
    };
  },
  listar_leads: async (ctx, a) => {
    const board = await getBoard(ctx, { id: a.funil_id }, { q: a.busca || undefined, status: a.situacao ?? "open" });
    if (!board) throw new AppError("not_found", "Funil não encontrado.");
    return {
      funil: board.pipeline.name,
      etapas: board.stages.map((s) => ({
        id: s.id,
        nome: s.name,
        leads: board.leads
          .filter((l) => l.stage_id === s.id)
          .slice(0, 100)
          .map((l) => ({ id: l.id, titulo: l.title, valor_cents: l.value_cents, moeda: l.currency, contato: l.contact_name, responsavel: l.owner_name, situacao: l.status })),
      })),
      motivos_de_perda: board.lossReasons.filter((r) => !r.archived_at).map((r) => ({ id: r.id, nome: r.name })),
    };
  },
  ver_lead: async (ctx, a) => {
    const l = await getLead(ctx, a.lead_id);
    return { ...l.lead, contato: l.contact, empresa: l.company, linha_do_tempo: l.activities.slice(0, 30), notas: l.notes, tarefas: l.tasks };
  },
  criar_lead: async (ctx, a) => {
    const cents = a.valor ? parseMoneyToCents(a.valor) : 0;
    if (cents === null) throw new AppError("validation_failed", "Valor inválido. Use, por exemplo, 1.500,00.");
    return createLead(ctx, { pipeline_id: a.funil_id, contact_id: a.contato_id, title: a.titulo, value_cents: cents, stage_id: a.etapa_id });
  },
  mover_lead: async (ctx, a) => moveLead(ctx, a.lead_id, { stage_id: a.etapa_id, lost_reason_id: a.motivo_perda_id ?? null }),
  anotar_lead: async (ctx, a) => addLeadNote(ctx, a.lead_id, { body: a.nota }),
  listar_conversas: async (ctx, a) => {
    const { items } = await listConversations(ctx, { scope: a.escopo ?? "all", status: a.situacao ?? "open", q: a.busca || undefined, limit: a.limite });
    return {
      conversas: items.map((c) => {
        const { sort_at, ...rest } = c as typeof c & { sort_at?: unknown };
        void sort_at;
        return rest;
      }),
    };
  },
  ler_conversa: async (ctx, a) => {
    const { items } = await listMessages(ctx, a.conversa_id, { limit: a.limite });
    return {
      mensagens: items.map((m) => ({
        id: m.id,
        de: m.direction === "in" ? "cliente" : (m.sent_via ?? "equipe"),
        texto: m.body ?? m.derived_text ?? null,
        tipo: m.type,
        status: m.status,
        em: m.sent_at,
      })),
    };
  },
  enviar_mensagem: async (ctx, a) => {
    const m = await sendMessage(ctx, a.conversa_id, { body: a.texto });
    return { mensagem_id: m.id, status: m.status, aviso: "Mensagem na fila: o envio respeita o limite do número (anti-ban) e o STOP do cliente." };
  },
  listar_tarefas: async (ctx, a) => ({
    tarefas: await listTasks(ctx, { scope: a.escopo ?? "mine", status: a.situacao ?? "open", lead_id: a.lead_id, limit: a.limite }),
  }),
  criar_tarefa: async (ctx, a) => createTask(ctx, { title: a.titulo, due_at: a.prazo || undefined, lead_id: a.lead_id ?? null, contact_id: a.contato_id ?? null }),
  ver_agenda: async (ctx, a) => {
    const from = new Date();
    const rows = await listBookings(ctx, { from, to: new Date(from.getTime() + a.dias * 86_400_000) });
    return { reunioes: rows };
  },
  ver_catalogo: async (ctx) => ({
    itens: (await listCatalog(ctx, { activeOnly: true })).map((i) => ({ id: i.id, nome: i.name, descricao: i.description, preco_cents: i.price_cents, moeda: i.currency, unidade: i.unit })),
  }),
  listar_propostas: async (ctx, a) => ({
    propostas: (await listProposals(ctx, { status: a.situacao, contactId: a.contato_id })).map((p) => ({
      id: p.id,
      numero: p.number,
      titulo: p.title,
      contato: p.contact_name,
      situacao: p.shown_status,
      total_cents: p.total_cents,
      moeda: p.currency,
      validade: p.valid_until,
    })),
  }),
  resultados_do_mes: async (ctx, a) => {
    const r = await getResults(ctx, a.mes ?? null);
    return { mes: r.period, numeros: r.current, taxas: resultsRates(r.current), mes_anterior: r.previous, origens: r.sources };
  },
};

/** Roda a ferramenta: confere permissão e argumentos; erro de validação/regra volta como AppError/ZodError. */
export async function runMcpTool(ctx: RequestCtx, name: string, args: unknown): Promise<unknown> {
  const spec = MCP_TOOLS.find((t) => t.name === name);
  if (!spec) throw new AppError("not_found", `Ferramenta desconhecida: ${name}.`);
  if (!can(ctx.role, spec.permission as Permission)) throw new AppError("forbidden", "O token não tem permissão para esta ferramenta.");
  const key = spec.name as McpToolName;
  const parsed = (ARGS[key] as z.ZodType).parse(args ?? {});
  return (RUN[key] as Runner<McpToolName>)(ctx, parsed as never);
}
