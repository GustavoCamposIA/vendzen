"use client";

import { useTransition } from "react";
import { DownloadIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { lgpdExportUrlAction } from "../actions";

/** Baixa o ZIP por URL assinada de 5 minutos (cada clique fica na auditoria). */
export function DownloadExportButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await lgpdExportUrlAction(id);
          if (r.ok && r.url) window.location.assign(r.url);
          else toast.error(r.error ?? "Arquivo indisponível.");
        })
      }
    >
      {pending ? <Loader2Icon className="animate-spin" aria-hidden /> : <DownloadIcon aria-hidden />}
      Baixar os dados (ZIP)
    </Button>
  );
}
