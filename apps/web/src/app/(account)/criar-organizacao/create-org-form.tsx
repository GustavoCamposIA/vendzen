"use client";

import { useActionState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { createOrganizationAction } from "../actions";

export function CreateOrgForm() {
  const [state, action] = useActionState(createOrganizationAction, initialActionState);
  return (
    <Card>
      <CardContent>
        <form action={action} className="grid gap-4" noValidate>
          <FormError state={state} />
          <Field label="Nome da empresa" name="name" placeholder="Clínica Sorriso" required state={state} />
          <Field
            label="Identificador (opcional)"
            name="slug"
            placeholder="clinica-sorriso"
            hint="Letras minúsculas, números e hífen. Se vazio, geramos a partir do nome."
            state={state}
          />
          <SubmitButton pendingLabel="Criando…">Criar organização</SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
}
