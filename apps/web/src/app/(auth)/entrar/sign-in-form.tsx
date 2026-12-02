"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FormError, SubmitButton } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { signInAction } from "../actions";

export function SignInForm({ next }: { next: string }) {
  const [state, action] = useActionState(signInAction, initialActionState);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Entrar</CardTitle>
        <CardDescription>Use seu e-mail e senha.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="grid gap-4" noValidate>
          <input type="hidden" name="next" value={next} />
          <FormError state={state} />
          <Field label="E-mail" name="email" type="email" autoComplete="email" required state={state} />
          <Field label="Senha" name="password" type="password" autoComplete="current-password" required state={state} />
          <SubmitButton pendingLabel="Entrando…">Entrar</SubmitButton>
          <Link href="/esqueci-senha" className="text-muted-foreground text-center text-sm underline underline-offset-4">
            Esqueci minha senha
          </Link>
        </form>
      </CardContent>
    </Card>
  );
}
