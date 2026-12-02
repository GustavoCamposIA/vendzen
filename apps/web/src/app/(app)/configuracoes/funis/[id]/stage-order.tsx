"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reorderStagesAction } from "@/app/(app)/crm/actions";

/** Sobe/desce uma etapa (troca com a vizinha e grava a ordem inteira). */
export function StageOrder({ pipelineId, ids, index, name }: { pipelineId: string; ids: string[]; index: number; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const move = (delta: number) =>
    start(async () => {
      const next = [...ids];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item!);
      const r = await reorderStagesAction(pipelineId, next);
      if (!r.ok) toast.error(r.error ?? "Não foi possível reordenar.");
      router.refresh();
    });
  return (
    <span className="flex">
      <Button type="button" variant="ghost" size="icon" className="size-7" disabled={pending || index === 0} onClick={() => move(-1)} aria-label={`Subir ${name}`}>
        <ArrowUpIcon className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        disabled={pending || index === ids.length - 1}
        onClick={() => move(1)}
        aria-label={`Descer ${name}`}
      >
        <ArrowDownIcon className="size-3.5" />
      </Button>
    </span>
  );
}
