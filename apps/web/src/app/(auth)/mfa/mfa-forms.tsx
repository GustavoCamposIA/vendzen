"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { signOutAction } from "../actions";
import { redeemRecoveryCodeAction, verifyMfaAction } from "./actions";

export function MfaForms({ next }: { next: string }) {
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [totpState, totpAction] = useActionState(verifyMfaAction, initialActionState);
  const [recState, recAction] = useActionState(redeemRecoveryCodeAction, initialActionState);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Verificação em duas etapas</CardTitle>
        <CardDescription>
          {mode === "totp"
            ? "Digite o código de 6 dígitos do seu aplicativo autenticador."
            : "Use um dos códigos de recuperação que você guardou. O autenticador será desvinculado e você poderá cadastrar outro."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {mode === "totp" ? (
          <form action={totpAction} className="grid gap-4" noValidate>
            <input type="hidden" name="next" value={next} />
            <FormError state={totpState} />
            <Field
              label="Código"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              autoFocus
              required
              state={totpState}
            />
            <div className="flex items-center gap-2">
              <Checkbox id="trust" name="trust" />
              <Label htmlFor="trust" className="font-normal">
                Confiar neste dispositivo por 30 dias
              </Label>
            </div>
            <SubmitButton pendingLabel="Verificando…">Verificar</SubmitButton>
          </form>
        ) : (
          <form action={recAction} className="grid gap-4" noValidate>
            <FormError state={recState} />
            <Field label="Código de recuperação" name="recovery_code" placeholder="xxxxx-xxxxx" autoComplete="off" required state={recState} />
            <SubmitButton pendingLabel="Verificando…">Usar código</SubmitButton>
          </form>
        )}
        <Button variant="link" type="button" onClick={() => setMode(mode === "totp" ? "recovery" : "totp")}>
          {mode === "totp" ? "Perdi o acesso ao autenticador" : "Voltar ao código do autenticador"}
        </Button>
        <form action={signOutAction}>
          <Button variant="ghost" type="submit" className="w-full">
            Sair
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
