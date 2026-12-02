"use client";

import { useActionState } from "react";
import { FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { acceptInvitationAction } from "../../../(account)/actions";

export function AcceptInvitationForm({ token }: { token: string }) {
  const [state, action] = useActionState(acceptInvitationAction, initialActionState);
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="token" value={token} />
      <FormError state={state} />
      <SubmitButton pendingLabel="Entrando…">Aceitar convite</SubmitButton>
    </form>
  );
}
