"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { AVAILABILITY_LABELS, AVAILABILITY_STATUSES } from "@vendzen/core";
import { setAvailabilityAction } from "@/app/(app)/atendimento/actions";

const DOT: Record<string, string> = {
  online: "bg-emerald-500",
  away: "bg-amber-500",
  offline: "bg-muted-foreground/50",
};

/** Disponibilidade da própria pessoa: só "Disponível" recebe conversas do rodízio. */
export function AvailabilityToggle({ status }: { status: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className={`size-2.5 shrink-0 rounded-full ${DOT[status] ?? DOT.offline}`} aria-hidden />
      <label htmlFor="my-availability" className="text-muted-foreground">
        Meu status
      </label>
      <select
        id="my-availability"
        value={status}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value;
          start(async () => {
            const res = await setAvailabilityAction(next);
            if (!res.ok) toast.error(res.error ?? "Não foi possível mudar o status.");
            router.refresh();
          });
        }}
        className="border-input bg-card shadow-field h-7 flex-1 rounded-md border px-2 text-sm"
        title="Só quem está Disponível recebe conversas da distribuição automática"
      >
        {AVAILABILITY_STATUSES.map((s) => (
          <option key={s} value={s}>
            {AVAILABILITY_LABELS[s]}
          </option>
        ))}
      </select>
    </div>
  );
}
