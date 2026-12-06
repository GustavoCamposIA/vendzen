"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { recheckGoogleIntegrationAction, removeGoogleIntegrationAction, saveGoogleIntegrationAction } from "../actions";

/** ID e chave secreta do cliente OAuth. Salvar testa com o Google antes de gravar. */
export function GoogleIntegrationForm({ clientId, replacing }: { clientId: string | null; replacing: boolean }) {
  const [state, action] = useActionState(saveGoogleIntegrationAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action} className="grid max-w-xl gap-4" noValidate>
      <FormError state={state} />
      <Field
        label="ID do cliente"
        name="client_id"
        defaultValue={clientId ?? ""}
        placeholder="1234567890-abc123.apps.googleusercontent.com"
        autoComplete="off"
        spellCheck={false}
        hint="Termina em .apps.googleusercontent.com."
        state={state}
      />
      <Field
        label="Chave secreta do cliente"
        name="client_secret"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        hint={replacing ? "Por segurança, a chave salva não aparece: cole de novo para trocar." : "Começa com GOCSPX-. Fica cifrada e não aparece de novo."}
        state={state}
      />
      <div>
        <SubmitButton pendingLabel="Testando com o Google…">Salvar e testar</SubmitButton>
      </div>
    </form>
  );
}

export function RecheckGoogleButton() {
  const [state, action, pending] = useActionState(recheckGoogleIntegrationAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action}>
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Testando…" : "Testar de novo"}
      </Button>
      <FormError state={state} />
    </form>
  );
}

export function RemoveGoogleButton() {
  const [state, action, pending] = useActionState(removeGoogleIntegrationAction, initialActionState);
  useActionToast(state);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Remover a credencial do Google? As agendas param de sincronizar até alguém configurar de novo.")) e.preventDefault();
      }}
    >
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        Remover
      </Button>
      <FormError state={state} />
    </form>
  );
}
