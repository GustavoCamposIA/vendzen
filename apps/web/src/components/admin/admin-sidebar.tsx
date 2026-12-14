"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftIcon, ChevronsUpDownIcon, HomeIcon, LogOutIcon, SproutIcon } from "lucide-react";
import { shortSha } from "@vendzen/core";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { NAV_ICONS } from "@/components/app-shell/nav-icons";
import { ADMIN_NAV, adminNavMatch } from "./admin-nav";

export type ConsolePulse = {
  vigia: "ok" | "sem_sinal" | "nunca";
  currentSha: string | null;
  updateAvailable: boolean;
  diskLow: boolean;
};

const VIGIA_TEXT: Record<ConsolePulse["vigia"], string> = {
  ok: "Vigia ativo",
  sem_sinal: "Vigia sem sinal",
  nunca: "Vigia não instalado",
};

function initials(name: string) {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** Barra lateral do console da plataforma: grupos, avisos (versão nova, disco) e o pulso da VPS. */
export function AdminSidebar({
  user,
  pulse,
  brand = "Vendzen",
  signOut,
}: {
  user: { email: string; fullName: string };
  pulse: ConsolePulse;
  /** Fase 12c: nome da marca da instalação. */
  brand?: string;
  signOut: () => Promise<void>;
}) {
  const pathname = usePathname();
  const active = adminNavMatch(pathname)?.href;
  const flags: Record<string, string | null> = {
    "/admin/atualizacoes": pulse.updateAvailable ? "versão nova disponível" : null,
    "/admin/backups": pulse.diskLow ? "disco quase cheio" : null,
  };

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <Link
          href="/admin"
          className="focus-visible:ring-sidebar-ring flex items-center gap-2.5 rounded-lg px-1.5 pt-2 pb-1 outline-none focus-visible:ring-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <span
            aria-hidden
            className="from-sidebar-primary to-highlight text-sidebar-primary-foreground ring-sidebar-primary/30 flex size-9 shrink-0 items-center justify-center rounded-xl bg-linear-to-br shadow-[0_6px_20px_-6px] shadow-black/40 ring-1"
          >
            <SproutIcon className="size-5" />
          </span>
          <span className="grid leading-tight group-data-[collapsible=icon]:hidden">
            <span className="text-sidebar-accent-foreground truncate text-base font-bold tracking-tight">{brand}</span>
            <span className="text-sidebar-primary text-[10px] font-semibold tracking-[0.16em] uppercase">Console da plataforma</span>
          </span>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Admin">
          {ADMIN_NAV.map((g) => (
            <SidebarGroup key={g.key}>
              <SidebarGroupLabel className="text-sidebar-foreground/60 text-[10px] tracking-[0.14em] uppercase">{g.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {g.items.map((item) => {
                    const Icon = NAV_ICONS[item.icon] ?? HomeIcon;
                    const isActive = item.href === active;
                    const flag = flags[item.href];
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={isActive} tooltip={item.label}>
                          <Link href={item.href} aria-current={isActive ? "page" : undefined}>
                            <Icon />
                            <span>{item.label}</span>
                          </Link>
                        </SidebarMenuButton>
                        {flag ? (
                          <SidebarMenuBadge>
                            <span className="bg-sidebar-primary ring-sidebar size-2 rounded-full ring-2" role="img" aria-label={flag} />
                          </SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>

      <SidebarFooter>
        {/* Pulso da VPS: versão em uso e o vigia (some com a barra só de ícones). */}
        <div className="bg-sidebar-accent/60 ring-sidebar-border grid gap-1 rounded-xl px-3 py-2.5 text-xs ring-1 group-data-[collapsible=icon]:hidden">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sidebar-foreground/70">Versão</span>
            <span className="text-sidebar-accent-foreground font-mono">{shortSha(pulse.currentSha)}</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className={`size-2 shrink-0 rounded-full ${
                pulse.vigia === "ok" ? "bg-sidebar-primary shadow-[0_0_0_3px] shadow-sidebar-primary/25" : pulse.vigia === "sem_sinal" ? "bg-destructive" : "bg-sidebar-foreground/40"
              }`}
            />
            <span className="text-sidebar-foreground">{VIGIA_TEXT[pulse.vigia]}</span>
          </div>
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" aria-label="Menu da conta">
                  <span className="bg-sidebar-primary text-sidebar-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold">
                    {initials(user.fullName || user.email)}
                  </span>
                  <span className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{user.fullName || user.email}</span>
                    <span className="text-sidebar-foreground/70 truncate text-xs">Admin da plataforma</span>
                  </span>
                  <ChevronsUpDownIcon className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-60">
                <DropdownMenuLabel className="truncate font-normal">{user.email}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/inicio">
                    <ArrowLeftIcon /> Voltar ao app
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <form action={signOut} className="w-full">
                    <button type="submit" className="flex w-full items-center gap-2">
                      <LogOutIcon className="size-4" /> Sair
                    </button>
                  </form>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
