"use client";

import { useActionState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { createApiTokenAction } from "../../actions";

const selectClass = "border-input bg-card shadow-field h-9 rounded-md border px-3 text-sm";

export function CreateTokenForm({ roles }: { roles: Array<{ value: string; label: string }> }) {
  const [state, action] = useActionState(createApiTokenAction, initialActionState);
  const token = state.ok ? (state.data?.token as string | undefined) : undefined;

  return (
    <div className="grid gap-4">
      <form action={action} className="grid gap-4 sm:grid-cols-[1fr_180px_160px_auto] sm:items-end" noValidate>
        <Field label="Nome" name="name" placeholder="n8n produção" required state={state} />
        <div className="grid gap-1.5">
          <Label htmlFor="f-max-role">Papel máximo</Label>
          <select id="f-max-role" name="max_role" defaultValue="agent" className={selectClass}>
            {roles.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="f-expires">Validade</Label>
          <select id="f-expires" name="expires_in_days" defaultValue="365" className={selectClass}>
            <option value="30">30 dias</option>
            <option value="90">90 dias</option>
            <option value="365">1 ano</option>
            <option value="never">Não expira</option>
          </select>
        </div>
        <SubmitButton pendingLabel="Criando…">Criar token</SubmitButton>
      </form>
      <FormError state={state} />
      {token ? (
        <Alert>
          <AlertTitle>Copie o token agora</AlertTitle>
          <AlertDescription className="grid gap-2">
            <p>Ele não será mostrado de novo. Guarde num cofre de senhas ou nas variáveis da sua integração.</p>
            <div className="flex gap-2">
              <Input readOnly value={token} aria-label="Token gerado" className="font-mono" />
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  await navigator.clipboard.writeText(token);
                  toast.success("Token copiado.");
                }}
              >
                Copiar
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
