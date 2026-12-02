"use client";

import { useActionState } from "react";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { changePasswordAction } from "../../actions";

export function PasswordForm() {
  const [state, action] = useActionState(changePasswordAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action} className="grid gap-4" noValidate>
      <FormError state={state} />
      <Field label="Nova senha" name="password" type="password" autoComplete="new-password" required state={state} />
      <Field label="Repita a nova senha" name="confirm" type="password" autoComplete="new-password" required state={state} />
      <div>
        <SubmitButton>Trocar senha</SubmitButton>
      </div>
    </form>
  );
}
