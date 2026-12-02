"use client";

import { useActionState } from "react";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { updateProfileAction } from "../actions";

export function ProfileForm({ fullName }: { fullName: string }) {
  const [state, action] = useActionState(updateProfileAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action} className="grid gap-4" noValidate>
      <FormError state={state} />
      <Field label="Nome" name="full_name" defaultValue={fullName} autoComplete="name" required state={state} />
      <div>
        <SubmitButton>Salvar</SubmitButton>
      </div>
    </form>
  );
}
