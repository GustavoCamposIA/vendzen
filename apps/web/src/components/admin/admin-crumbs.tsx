"use client";

import { usePathname } from "next/navigation";
import { ChevronRightIcon } from "lucide-react";
import { adminNavMatch } from "./admin-nav";

/** Caminho no topo do console: Console › grupo › tela (os links ficam na barra lateral). */
export function AdminCrumbs() {
  const match = adminNavMatch(usePathname());
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm">
      <span className="text-muted-foreground truncate">Console</span>
      {match ? (
        <>
          <ChevronRightIcon aria-hidden className="text-muted-foreground/70 hidden size-3.5 shrink-0 sm:block" />
          <span className="text-muted-foreground hidden truncate sm:inline">{match.group}</span>
          <ChevronRightIcon aria-hidden className="text-muted-foreground/70 size-3.5 shrink-0" />
          <span className="truncate font-medium">{match.label}</span>
        </>
      ) : null}
    </div>
  );
}
