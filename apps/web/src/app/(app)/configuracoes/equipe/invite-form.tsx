"use client";

import { useActionState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { inviteMemberAction } from "../../actions";

export function InviteForm({ roles }: { roles: Array<{ value: string; label: string }> }) {
  const [state, action] = useActionState(inviteMemberAction, initialActionState);
  useActionToast(state);
  const link = state.ok ? (state.data?.link as string | undefined) : undefined;

  return (
    <div className="grid gap-4">
      <form action={action} className="grid gap-4 sm:grid-cols-[1fr_200px_auto] sm:items-end" noValidate>
        <Field label="E-mail" name="email" type="email" required state={state} />
        <div className="grid gap-1.5">
          <Label htmlFor="f-role">Papel</Label>
          <select id="f-role" name="role" defaultValue="agent" className="border-input bg-card shadow-field h-9 rounded-md border px-3 text-sm">
            {roles.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <SubmitButton pendingLabel="Enviando…">Convidar</SubmitButton>
      </form>
      <FormError state={state} />
      {link ? (
        <div className="grid gap-1.5">
          <Label htmlFor="invite-link">Link do convite (mostrado só agora)</Label>
          <div className="flex gap-2">
            <Input id="invite-link" readOnly value={link} />
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                toast.success("Link copiado.");
              }}
            >
              Copiar
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
