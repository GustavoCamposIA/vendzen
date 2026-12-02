"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { forgotPasswordAction } from "../actions";

export default function ForgotPasswordPage() {
  const [state, action] = useActionState(forgotPasswordAction, initialActionState);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Esqueci minha senha</CardTitle>
        <CardDescription>Enviamos um link para você criar uma nova senha.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {state.ok && state.message ? (
          <Alert role="status">
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
        ) : (
          <form action={action} className="grid gap-4" noValidate>
            <FormError state={state} />
            <Field label="E-mail" name="email" type="email" autoComplete="email" required state={state} />
            <SubmitButton pendingLabel="Enviando…">Enviar link</SubmitButton>
          </form>
        )}
        <Link href="/entrar" className="text-muted-foreground text-center text-sm underline underline-offset-4">
          Voltar para o login
        </Link>
      </CardContent>
    </Card>
  );
}
