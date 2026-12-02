import type { Permission } from "@leadify/core";

/**
 * Navegação lateral. TODA tela do app precisa de uma entrada aqui (spec §4: nenhuma
 * tela só acessível por URL). Itens com `phase` maior que a atual ficam ocultos.
 */
export const CURRENT_PHASE = 1;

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
  { key: "home", items: [{ key: "home", href: "/inicio", icon: "home", phase: 1 }] },
  { key: "service", items: [{ key: "inbox", href: "/atendimento", icon: "inbox", phase: 3 }] },
  {
    key: "crm",
    items: [
      { key: "kanban", href: "/crm/funil", icon: "kanban", phase: 2 },
      { key: "contacts", href: "/crm/contatos", icon: "contacts", phase: 2 },
    ],
  },
  { key: "ai", items: [{ key: "agents", href: "/ia/agentes", icon: "bot", phase: 4 }] },
  { key: "channels", items: [{ key: "connections", href: "/canais/conexoes", icon: "plug", phase: 3 }] },
  { key: "analytics", items: [{ key: "audit", href: "/analise/auditoria", icon: "audit", permission: "audit.read", phase: 1 }] },
  {
    key: "organization",
    items: [
      { key: "orgSettings", href: "/configuracoes/organizacao", icon: "building", phase: 1 },
      { key: "team", href: "/configuracoes/equipe", icon: "users", phase: 1 },
      { key: "apiTokens", href: "/configuracoes/api-tokens", icon: "key", permission: "api_tokens.manage", phase: 1 },
    ],
  },
];
