"use client";

import { useActionState, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { confirmMfaEnrollAction, startMfaEnrollAction } from "../../actions";
import { RecoveryCodes } from "./recovery-codes";

type Enrollment = { factorId: string; qrCode: string; secret: string };

export function MfaEnroll() {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [startState, setStartState] = useState<ActionState>(initialActionState);
  const [pending, startTransition] = useTransition();
  const [state, action] = useActionState(confirmMfaEnrollAction, initialActionState);

  const codes = state.ok ? (state.data?.recoveryCodes as string[] | undefined) : undefined;
  if (codes) return <RecoveryCodes codes={codes} />;

  if (!enrollment) {
    return (
      <div className="grid gap-3">
        <FormError state={startState} />
        <Button
          className="justify-self-start"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const r = await startMfaEnrollAction();
              setStartState(r);
              if (r.ok && r.data) setEnrollment(r.data as Enrollment);
            })
          }
        >
          {pending ? "Gerando…" : "Cadastrar autenticador"}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>Abra o aplicativo autenticador e escaneie o QR code.</li>
        <li>Digite o código de 6 dígitos que aparecer.</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element -- QR em data URI gerado pelo Supabase */}
      <img src={enrollment.qrCode} alt="QR code para o aplicativo autenticador" width={180} height={180} className="rounded border bg-white p-2" />
      <p className="text-muted-foreground text-xs">
        Sem câmera? Digite esta chave no app: <code className="break-all">{enrollment.secret}</code>
      </p>
      <form action={action} className="grid gap-3" noValidate>
        <input type="hidden" name="factor_id" value={enrollment.factorId} />
        <FormError state={state} />
        <Field label="Código" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required state={state} />
        <div>
          <SubmitButton pendingLabel="Verificando…">Ativar</SubmitButton>
        </div>
      </form>
    </div>
  );
}
