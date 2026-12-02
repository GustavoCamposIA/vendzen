"use client";

import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { signUpAction } from "../actions";

export function SignUpForm({ next }: { next: string }) {
  const [state, action] = useActionState(signUpAction, initialActionState);
  if (state.ok && state.message) {
    return (
      <Alert role="status">
        <AlertDescription>{state.message}</AlertDescription>
      </Alert>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Criar conta</CardTitle>
        <CardDescription>Depois você cria sua organização ou aceita um convite.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="grid gap-4" noValidate>
          <input type="hidden" name="next" value={next} />
          <FormError state={state} />
          <Field label="Seu nome" name="full_name" autoComplete="name" required state={state} />
          <Field label="E-mail" name="email" type="email" autoComplete="email" required state={state} />
          <Field
            label="Senha"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            hint="Mínimo de 10 caracteres, com maiúscula, minúscula e número."
            state={state}
          />
          <SubmitButton pendingLabel="Criando…">Criar conta</SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
}
