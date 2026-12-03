import Link from "next/link";
import { AlertTriangleIcon } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import type { RequestCtx } from "@/server/context";
import { listOpenAlerts } from "@/server/services/ai";
import { acknowledgeAlertAction } from "@/app/(app)/ia/actions";

const ALERT_LINK: Record<string, { href: string; label: string }> = {
  budget_warning: { href: "/ia/uso", label: "Ver uso" },
  budget_exceeded: { href: "/ia/uso", label: "Ver uso" },
  credential_invalid: { href: "/configuracoes/ia", label: "Trocar a chave" },
  provider_error: { href: "/ia/execucoes?status=failed", label: "Ver execuções" },
};

/** Faixa no topo do app para gerentes e admins: orçamento da IA e chave com problema. */
export async function AiAlerts({ ctx }: { ctx: RequestCtx }) {
  if (!["manager", "admin"].includes(ctx.role)) return null;
  const alerts = await listOpenAlerts(ctx);
  return (
    <>
      <RealtimeRefresh kinds={["ai_alert"]} />
      {alerts.map((a) => {
        const link = ALERT_LINK[a.kind];
        return (
          <div
            key={a.id}
            role="alert"
            className="flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
          >
            <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1">{a.message}</p>
            {link ? (
              <Link href={link.href} className="font-medium underline underline-offset-4">
                {link.label}
              </Link>
            ) : null}
            <ActionForm action={acknowledgeAlertAction} toastErrors>
              <input type="hidden" name="id" value={a.id} />
              <SubmitButton size="sm" variant="ghost" className="h-7">
                Entendi
              </SubmitButton>
            </ActionForm>
          </div>
        );
      })}
    </>
  );
}
