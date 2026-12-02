"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { EyeIcon } from "lucide-react";
import { formatCpf } from "@leadify/core";
import { Button } from "@/components/ui/button";
import { revealCpfAction } from "../../actions";

/** CPF mascarado; revelar é registrado na auditoria. */
export function CpfReveal({ contactId, canReveal }: { contactId: string; canReveal: boolean }) {
  const [cpf, setCpf] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (cpf) return <span className="tabular-nums">{formatCpf(cpf)}</span>;
  return (
    <span className="flex items-center gap-2">
      <span className="tabular-nums" aria-hidden>•••.•••.•••-••</span>
      <span className="sr-only">CPF oculto</span>
      {canReveal ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await revealCpfAction(contactId);
              if (r.ok && r.cpf) setCpf(r.cpf);
              else toast.error(r.error ?? "CPF indisponível.");
            })
          }
        >
          <EyeIcon /> Mostrar
        </Button>
      ) : null}
    </span>
  );
}
