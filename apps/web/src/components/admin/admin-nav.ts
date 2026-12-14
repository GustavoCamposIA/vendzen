/**
 * Navegação do console da plataforma (/admin): só o platform admin chega aqui (o layout
 * confere). Os ícones são chaves de `NAV_ICONS`.
 */
export type AdminNavItem = { href: string; label: string; icon: string };
export type AdminNavGroup = { key: string; label: string; items: AdminNavItem[] };

export const ADMIN_NAV: AdminNavGroup[] = [
  { key: "painel", label: "Painel", items: [{ href: "/admin", label: "Visão geral", icon: "adminHome" }] },
  {
    key: "clientes",
    label: "Clientes",
    items: [
      { href: "/admin/clientes", label: "Clínicas", icon: "agentHub" },
      { href: "/admin/organizacoes", label: "Organizações", icon: "building" },
      { href: "/admin/usuarios", label: "Usuários", icon: "users" },
    ],
  },
  {
    key: "sistema",
    label: "Sistema",
    items: [
      { href: "/admin/atualizacoes", label: "Atualizações", icon: "updates" },
      { href: "/admin/backups", label: "Backups", icon: "backups" },
      { href: "/admin/integracoes", label: "Integrações", icon: "plug" },
      { href: "/admin/configuracoes", label: "Configurações", icon: "settings" },
    ],
  },
];

/** Item do endereço (o de `href` mais longo que casa; "/admin" só exato ou como último recurso). */
export function adminNavMatch(pathname: string): (AdminNavItem & { group: string }) | null {
  let best: (AdminNavItem & { group: string }) | null = null;
  for (const g of ADMIN_NAV) {
    for (const i of g.items) {
      const hit = pathname === i.href || pathname.startsWith(`${i.href}/`);
      if (hit && (!best || i.href.length > best.href.length)) best = { ...i, group: g.label };
    }
  }
  return best;
}
