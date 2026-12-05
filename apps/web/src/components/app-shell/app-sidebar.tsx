"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowUpCircleIcon,
  BotIcon,
  Building2Icon,
  CalendarCogIcon,
  CalendarDaysIcon,
  CalendarSyncIcon,
  Clock3Icon,
  ChevronsUpDownIcon,
  LampDeskIcon,
  HomeIcon,
  InboxIcon,
  KanbanSquareIcon,
  KeyRoundIcon,
  LogOutIcon,
  PlugIcon,
  PlusIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SproutIcon,
  UserIcon,
  UsersIcon,
  ContactIcon,
  BriefcaseIcon,
  ListTodoIcon,
  WorkflowIcon,
  TagsIcon,
  NetworkIcon,
  ZapIcon,
  ActivityIcon,
  WebhookIcon,
  BookOpenIcon,
  GaugeIcon,
  SparklesIcon,
} from "lucide-react";
import { can, ROLE_LABELS, type OrgRole } from "@vendzen/core";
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
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { CURRENT_PHASE, NAV } from "./nav";

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  home: HomeIcon,
  inbox: InboxIcon,
  kanban: KanbanSquareIcon,
  contacts: ContactIcon,
  companies: BriefcaseIcon,
  tasks: ListTodoIcon,
  pipelines: WorkflowIcon,
  fields: TagsIcon,
  bot: BotIcon,
  plug: PlugIcon,
  audit: ScrollTextIcon,
  building: Building2Icon,
  users: UsersIcon,
  key: KeyRoundIcon,
  sectors: NetworkIcon,
  quickReplies: ZapIcon,
  knowledge: BookOpenIcon,
  aiOffice: LampDeskIcon,
  aiRuns: ActivityIcon,
  aiUsage: GaugeIcon,
  aiProvider: SparklesIcon,
  automations: WebhookIcon,
  lgpd: ShieldCheckIcon,
  calendar: CalendarDaysIcon,
  bookingTypes: CalendarCogIcon,
  availability: Clock3Icon,
  googleCalendar: CalendarSyncIcon,
};

function initials(name: string) {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

type Props = {
  org: { id: string; name: string; role: OrgRole };
  orgs: Array<{ id: string; name: string }>;
  user: { email: string; fullName: string };
  isPlatformAdmin: boolean;
  /** Versão nova do Vendzen esperando o clique (só platform admin; ADR 0034). */
  updateAvailable?: boolean;
  switchOrg: (form: FormData) => Promise<void>;
  signOut: () => Promise<void>;
};

export function AppSidebar({ org, orgs, user, isPlatformAdmin, updateAvailable = false, switchOrg, signOut }: Props) {
  const t = useTranslations("nav");
  const pathname = usePathname();

  const groups = NAV.map((g) => ({
    ...g,
    items: g.items.filter((i) => i.phase <= CURRENT_PHASE && (!i.permission || can(org.role, i.permission))),
  })).filter((g) => g.items.length > 0);
  // Item ativo = o de endereço mais longo que casa (em /agenda/tipos acende "Tipos", não "Reuniões").
  const activeHref = groups
    .flatMap((g) => g.items.map((i) => i.href))
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <Link
          href="/inicio"
          className="text-sidebar-primary focus-visible:ring-sidebar-ring flex items-center gap-2 rounded-md px-2 pt-2 pb-1 text-xl font-bold tracking-tight outline-none focus-visible:ring-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <SproutIcon className="size-6 shrink-0" aria-hidden />
          <span className="group-data-[collapsible=icon]:hidden">Vendzen</span>
        </Link>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" aria-label={t("switchOrg")} className="ring-sidebar-border ring-1">
                  <div className="bg-sidebar-primary text-sidebar-primary-foreground flex size-8 items-center justify-center rounded-md font-bold">
                    {org.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{org.name}</span>
                    <span className="text-sidebar-foreground/70 truncate text-xs">{ROLE_LABELS[org.role]}</span>
                  </div>
                  <ChevronsUpDownIcon className="ml-auto size-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>{t("switchOrg")}</DropdownMenuLabel>
                {orgs.map((o) => (
                  <DropdownMenuItem key={o.id} asChild>
                    <form action={switchOrg} className="w-full">
                      <input type="hidden" name="org_id" value={o.id} />
                      <button type="submit" className="w-full text-left" aria-current={o.id === org.id ? "true" : undefined}>
                        {o.name}
                        {o.id === org.id ? " ✓" : ""}
                      </button>
                    </form>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href="/criar-organizacao">
                    <PlusIcon /> {t("newOrg")}
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Principal">
          {groups.map((g) => (
            <SidebarGroup key={g.key}>
              {g.key !== "home" ? <SidebarGroupLabel className="text-[11px] tracking-wider uppercase">{t(`groups.${g.key}`)}</SidebarGroupLabel> : null}
              <SidebarGroupContent>
                <SidebarMenu>
                  {g.items.map((item) => {
                    const Icon = ICONS[item.icon] ?? HomeIcon;
                    const active = item.href === activeHref;
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={active} tooltip={t(item.key)}>
                          <Link href={item.href} aria-current={active ? "page" : undefined}>
                            <Icon />
                            <span>{t(item.key)}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
          {isPlatformAdmin ? (
            <SidebarGroup>
              <SidebarGroupLabel className="text-[11px] tracking-wider uppercase">{t("groups.platform")}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild isActive={pathname.startsWith("/admin")} tooltip={t("admin")}>
                      <Link href="/admin">
                        <ShieldIcon />
                        <span>{t("admin")}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  {updateAvailable ? (
                    <SidebarMenuItem>
                      <SidebarMenuButton asChild tooltip={t("updateAvailable")}>
                        <Link href="/admin/atualizacoes">
                          <ArrowUpCircleIcon className="text-highlight" />
                          <span>{t("updateAvailable")}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ) : null}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}
        </nav>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg">
                  <span
                    className="bg-highlight text-highlight-foreground flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                    aria-hidden
                  >
                    {initials(user.fullName || user.email)}
                  </span>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user.fullName || user.email}</span>
                    <span className="text-sidebar-foreground/70 truncate text-xs">{user.email}</span>
                  </div>
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-56">
                <DropdownMenuItem asChild>
                  <Link href="/conta">
                    <UserIcon /> {t("account")}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/conta/seguranca">
                    <ShieldCheckIcon /> {t("security")}
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <form action={signOut} className="w-full">
                    <button type="submit" className="flex w-full items-center gap-2">
                      <LogOutIcon className="size-4" /> {t("signOut")}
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
