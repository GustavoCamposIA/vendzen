import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/server/session";
import { PasswordForm } from "./password-form";

export const metadata = { title: "Trocar senha" };

export default async function PasswordPage() {
  await requireUser();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Nova senha</CardTitle>
        <CardDescription>Mínimo de 10 caracteres, com maiúscula, minúscula e número.</CardDescription>
      </CardHeader>
      <CardContent>
        <PasswordForm />
      </CardContent>
    </Card>
  );
}
