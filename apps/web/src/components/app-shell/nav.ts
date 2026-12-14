import type { Permission } from "@vendzen/core";

/**
 * Navegação lateral. TODA tela do app precisa de uma entrada aqui (spec §4: nenhuma
 * tela só acessível por URL). Itens com `phase` maior que a atual ficam ocultos.
 */
export const CURRENT_PHASE = 17;

/** Cookie com os grupos da barra lateral que a pessoa fechou (chaves separadas por ponto). */
export const NAV_CLOSED_COOKIE = "vzn_nav_closed";

export type NavItem = {
  /** Chave em messages/*.json → nav.<key>. */
  key: string;
  href: string;
  icon: string;
  permission?: Permission;
  phase: number;
};

export type NavGroup = { key: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  {
    key: "home",
    items: [
      { key: "home", href: "/inicio", icon: "home", phase: 1 },
      { key: "notifications", href: "/avisos", icon: "bell", phase: 10 },
    ],
  },
  {
    key: "service",
    items: [
      { key: "inbox", href: "/atendimento", icon: "inbox", permission: "inbox.read", phase: 3 },
      { key: "radar", href: "/atendimento/radar", icon: "radar", permission: "inbox.read", phase: 13 },
    ],
  },
  {
    key: "agenda",
    items: [
      { key: "agenda", href: "/agenda", icon: "calendar", permission: "calendar.view", phase: 8 },
      { key: "bookingTypes", href: "/agenda/tipos", icon: "bookingTypes", permission: "calendar.own", phase: 8 },
      { key: "availability", href: "/agenda/horarios", icon: "availability", permission: "calendar.own", phase: 8 },
      { key: "googleCalendar", href: "/agenda/google", icon: "googleCalendar", permission: "calendar.own", phase: 8 },
    ],
  },
  {
    key: "crm",
    items: [
      { key: "kanban", href: "/crm/funil", icon: "kanban", permission: "leads.read", phase: 2 },
      { key: "tasks", href: "/crm/tarefas", icon: "tasks", permission: "tasks.read", phase: 2 },
      { key: "contacts", href: "/crm/contatos", icon: "contacts", permission: "contacts.read", phase: 2 },
      { key: "companies", href: "/crm/empresas", icon: "companies", permission: "companies.read", phase: 2 },
      { key: "proposals", href: "/crm/propostas", icon: "proposals", permission: "leads.read", phase: 14 },
      { key: "catalog", href: "/crm/catalogo", icon: "catalog", permission: "leads.read", phase: 14 },
    ],
  },
  {
    key: "ai",
    items: [
      { key: "agentHub", href: "/ia/hub", icon: "agentHub", permission: "ai.manage", phase: 12 },
      { key: "agents", href: "/ia/agentes", icon: "bot", permission: "ai.manage", phase: 4 },
      { key: "routers", href: "/ia/triagem", icon: "routers", permission: "ai.manage", phase: 11 },
      { key: "skills", href: "/ia/habilidades", icon: "skills", permission: "ai.manage", phase: 16 },
      { key: "followups", href: "/ia/follow-ups", icon: "followups", permission: "followups.manage", phase: 10 },
      { key: "aiOffice", href: "/ia/escritorio", icon: "aiOffice", permission: "ai.runs.view", phase: 7 },
      { key: "knowledge", href: "/ia/conhecimento", icon: "knowledge", permission: "ai.knowledge", phase: 4 },
      { key: "aiRuns", href: "/ia/execucoes", icon: "aiRuns", permission: "ai.runs.view", phase: 4 },
      { key: "aiUsage", href: "/ia/uso", icon: "aiUsage", permission: "ai.runs.view", phase: 4 },
    ],
  },
  {
    key: "channels",
    items: [
      { key: "connections", href: "/canais/conexoes", icon: "plug", permission: "channels.read", phase: 3 },
      { key: "automations", href: "/canais/automacoes", icon: "automations", permission: "automations.manage", phase: 5 },
    ],
  },
  {
    key: "analytics",
    items: [
      { key: "results", href: "/analise/resultados", icon: "results", permission: "reports.view", phase: 12 },
      { key: "performance", href: "/analise/desempenho", icon: "performance", permission: "reports.view", phase: 15 },
      { key: "campaigns", href: "/analise/campanhas", icon: "campaigns", permission: "campaigns.manage", phase: 12 },
      { key: "audit", href: "/analise/auditoria", icon: "audit", permission: "audit.read", phase: 1 },
    ],
  },
  {
    key: "organization",
    items: [
      { key: "orgSettings", href: "/configuracoes/organizacao", icon: "building", phase: 1 },
      { key: "team", href: "/configuracoes/equipe", icon: "users", phase: 1 },
      { key: "sectors", href: "/configuracoes/setores", icon: "sectors", permission: "sectors.manage", phase: 3 },
      { key: "quickReplies", href: "/configuracoes/respostas-rapidas", icon: "quickReplies", permission: "quick_replies.manage", phase: 3 },
      { key: "pipelines", href: "/configuracoes/funis", icon: "pipelines", permission: "pipelines.manage", phase: 2 },
      { key: "fields", href: "/configuracoes/campos", icon: "fields", permission: "crm_settings.manage", phase: 2 },
      { key: "aiProvider", href: "/configuracoes/ia", icon: "aiProvider", permission: "ai.credentials", phase: 4 },
      { key: "lgpd", href: "/configuracoes/lgpd", icon: "lgpd", permission: "lgpd.manage", phase: 5 },
      { key: "apiTokens", href: "/configuracoes/api-tokens", icon: "key", permission: "api_tokens.manage", phase: 1 },
    ],
  },
];

export type NavMatch = { group: string | null; itemKey: string; icon: string };

/** Telas fora da barra que pertencem a um item dela (detalhe do lead → Funil) ou a outro lugar. */
const EXTRA_ROUTES: Array<{ prefix: string } & NavMatch> = [
  { prefix: "/crm/leads", group: "crm", itemKey: "kanban", icon: "kanban" },
  { prefix: "/conta", group: null, itemKey: "account", icon: "user" },
  { prefix: "/criar-organizacao", group: null, itemKey: "newOrg", icon: "building" },
  { prefix: "/admin", group: "platform", itemKey: "admin", icon: "shield" },
];

/**
 * Item da navegação de um endereço (o de `href` mais longo que casa): dá o ícone e o grupo do
 * cabeçalho da página e do caminho no topo. Puro: não confere permissão nem fase.
 */
export function navMatch(pathname: string): NavMatch | null {
  const hit = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  let best: NavMatch | null = null;
  let len = 0;
  for (const g of NAV) {
    for (const i of g.items) {
      if (hit(i.href) && i.href.length > len) {
        best = { group: g.key === "home" ? null : g.key, itemKey: i.key, icon: i.icon };
        len = i.href.length;
      }
    }
  }
  for (const r of EXTRA_ROUTES) {
    if (hit(r.prefix) && r.prefix.length > len) {
      best = { group: r.group, itemKey: r.itemKey, icon: r.icon };
      len = r.prefix.length;
    }
  }
  return best;
}
