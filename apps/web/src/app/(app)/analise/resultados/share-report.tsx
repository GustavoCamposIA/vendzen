"use client";

import { useState, useTransition } from "react";
import { CopyIcon, ExternalLinkIcon, Share2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { shareReportAction } from "./actions";

export function ShareReport({ period }: { period: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const generate = () =>
    start(async () => {
      const r = await shareReportAction(period);
      if (r.ok) setUrl(r.url);
      else toast.error(r.error);
    });

  if (!url) {
    return (
      <Button size="sm" variant="outline" onClick={generate} disabled={pending}>
        <Share2Icon /> {pending ? "Gerando…" : "Relatório para o cliente"}
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input readOnly value={url} aria-label="Link do relatório (vale 30 dias)" className="h-8 w-72 max-w-full text-xs" onFocus={(e) => e.currentTarget.select()} />
      <Button
        size="sm"
        variant="outline"
        onClick={async () => {
          await navigator.clipboard.writeText(url);
          toast.success("Link copiado. Vale por 30 dias.");
        }}
      >
        <CopyIcon /> Copiar
      </Button>
      <Button asChild size="sm" variant="ghost">
        <a href={url} target="_blank" rel="noreferrer">
          <ExternalLinkIcon /> Abrir
        </a>
      </Button>
    </div>
  );
}
