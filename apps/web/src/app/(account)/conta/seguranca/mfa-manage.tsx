"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/form";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { disableMfaAction, regenerateRecoveryCodesAction } from "../../actions";
import { RecoveryCodes } from "./recovery-codes";

export function MfaManage({ codesLeft }: { codesLeft: number }) {
  const [state, setState] = useState<ActionState>(initialActionState);
  const [pending, startTransition] = useTransition();
  const codes = state.ok ? (state.data?.recoveryCodes as string[] | undefined) : undefined;

  return (
    <div className="grid gap-4">
      <p className="text-sm">
        Códigos de recuperação restantes: <strong>{codesLeft}</strong>
        {codesLeft <= 3 ? " — gere novos para não ficar sem acesso." : ""}
      </p>
      {codes ? <RecoveryCodes codes={codes} /> : null}
      <FormError state={state} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => startTransition(async () => setState(await regenerateRecoveryCodesAction()))}
        >
          Gerar novos códigos de recuperação
        </Button>
        <Button
          variant="destructive"
          disabled={pending}
          onClick={() => {
            if (!confirm("Desativar a verificação em duas etapas? Sua conta fica menos protegida.")) return;
            startTransition(async () => {
              const r = await disableMfaAction();
              setState(r);
              if (r.ok) toast.success(r.message ?? "Desativada.");
            });
          }}
        >
          Desativar
        </Button>
      </div>
    </div>
  );
}
