"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronRightIcon } from "lucide-react";
import { navMatch } from "./nav";
import { NAV_ICONS } from "./nav-icons";
import { Initials } from "@/components/surfaces";

/**
 * Título + descrição + ações de uma página do app. O ícone e o rótulo do grupo vêm da
 * navegação (`navMatch`); `icon` (chave de `NAV_ICONS`) e `eyebrow` trocam quando precisa.
 */
export function PageHeader({
  title,
  description,
  actions,
  icon,
  eyebrow,
  avatarName,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: string;
  eyebrow?: string;
  /** Página de uma pessoa: as iniciais dela no lugar do ícone. */
  avatarName?: string;
}) {
  const pathname = usePathname();
  const t = useTranslations("nav");
  const match = navMatch(pathname);
  const Icon = NAV_ICONS[icon ?? match?.icon ?? ""];
  const label = eyebrow ?? (match?.group ? t(`groups.${match.group}`) : null);
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3.5">
        {avatarName ? (
          <Initials name={avatarName} className="mt-0.5 size-11 text-sm" />
        ) : Icon ? (
          <span
            aria-hidden
            className="from-primary to-chart-2 text-highlight shadow-card ring-primary/15 relative mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-xl bg-linear-to-br ring-1"
          >
            <Icon className="size-5" />
            <span className="bg-highlight ring-background absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2" />
          </span>
        ) : null}
        <div className="min-w-0">
          {label ? <p className="text-primary text-[11px] font-semibold tracking-[0.12em] uppercase">{label}</p> : null}
          <h1 className="text-2xl leading-tight font-semibold tracking-tight">{title}</h1>
          {description ? <p className="text-muted-foreground mt-1 max-w-2xl text-sm text-pretty">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Caminho no topo do app: empresa › grupo › tela (só texto: os links ficam na barra lateral). */
export function HeaderCrumbs({ orgName }: { orgName: string }) {
  const pathname = usePathname();
  const t = useTranslations("nav");
  const match = navMatch(pathname);
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm">
      <span className="text-muted-foreground truncate">{orgName}</span>
      {match?.group ? (
        <>
          <ChevronRightIcon aria-hidden className="text-muted-foreground/70 size-3.5 shrink-0" />
          <span className="text-muted-foreground hidden truncate sm:inline">{t(`groups.${match.group}`)}</span>
        </>
      ) : null}
      {match ? (
        <>
          <ChevronRightIcon aria-hidden className={`text-muted-foreground/70 size-3.5 shrink-0 ${match.group ? "hidden sm:block" : ""}`} />
          <span className="truncate font-medium">{t(match.itemKey)}</span>
        </>
      ) : null}
    </div>
  );
}
