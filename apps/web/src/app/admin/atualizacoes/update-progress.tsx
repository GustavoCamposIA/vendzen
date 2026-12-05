"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, Loader2Icon } from "lucide-react";
import { UPDATE_STEPS, UPDATE_STEP_LABELS, updateStepIndex, type UpdateKind } from "@vendzen/core";

type Open = { id: string; kind: UpdateKind; status: string; step: string | null };

const POLL_MS = 3000;

/**
 * Andamento do pedido aberto: consulta a cada 3 s. Na etapa "app" o sistema reinicia e a consulta
 * falha por uns segundos: a tela avisa e continua tentando. Quando o pedido termina, recarrega a página.
 */
export function UpdateProgress({ initial }: { initial: Open }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open | null>(initial);
  const [offline, setOffline] = useState(false);
  const done = useRef(false);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/admin/updates", { cache: "no-store", headers: { Accept: "application/json" } });
        const body = res.ok && res.headers.get("content-type")?.includes("application/json") ? await res.json() : null;
        if (!alive) return;
        if (!body?.ok) {
          setOffline(true);
          return;
        }
        setOffline(false);
        const next = body.data.open as Open | null;
        if (!next || next.id !== initial.id) {
          if (!done.current) {
            done.current = true;
            router.refresh();
          }
          return;
        }
        setOpen(next);
      } catch {
        if (alive) setOffline(true);
      }
    };
    const timer = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [initial.id, router]);

  if (!open) return null;
  const current = updateStepIndex(open.step);

  return (
    <div className="grid gap-3" aria-live="polite">
      {open.kind === "verificar" ? (
        <p className="flex items-center gap-2 text-sm">
          <Loader2Icon className="size-4 animate-spin" aria-hidden />
          {open.status === "pendente" ? "Esperando o vigia (até 1 minuto)…" : "Verificando se há versão nova…"}
        </p>
      ) : (
        <>
          <p className="flex items-center gap-2 text-sm font-medium">
            <Loader2Icon className="size-4 animate-spin" aria-hidden />
            {open.status === "pendente" ? "Esperando o vigia começar (até 1 minuto)…" : "Atualizando. Não precisa ficar nesta tela."}
          </p>
          <ol className="grid gap-1.5 text-sm">
            {UPDATE_STEPS.filter((s) => s !== "pronto").map((s, i) => {
              const state = open.status === "pendente" ? "todo" : i < current ? "done" : i === current ? "now" : "todo";
              return (
                <li key={s} className="flex items-center gap-2" aria-current={state === "now" ? "step" : undefined}>
                  <span
                    className={
                      state === "done"
                        ? "bg-primary text-primary-foreground flex size-5 items-center justify-center rounded-full"
                        : state === "now"
                          ? "border-primary text-primary flex size-5 items-center justify-center rounded-full border-2"
                          : "text-muted-foreground flex size-5 items-center justify-center rounded-full border"
                    }
                  >
                    {state === "done" ? <CheckIcon className="size-3" aria-hidden /> : <span className="text-[10px]">{i + 1}</span>}
                  </span>
                  <span className={state === "todo" ? "text-muted-foreground" : undefined}>
                    {UPDATE_STEP_LABELS[s]}
                    {state === "done" ? <span className="sr-only"> (feito)</span> : state === "now" ? <span className="sr-only"> (agora)</span> : null}
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {offline ? (
        <p className="text-muted-foreground text-sm" role="status">
          O sistema está reiniciando com a versão nova. Já volta…
        </p>
      ) : null}
    </div>
  );
}
