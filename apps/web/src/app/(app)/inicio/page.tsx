import Link from "next/link";
import { CheckCircle2Icon, CircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { getOnboardingStatus } from "@/server/services/organizations";

export const metadata = { title: "Início" };

export default async function HomePage() {
  const { ctx, user, membership } = await requireOrg();
  const steps = await getOnboardingStatus(ctx);
  const done = steps.filter((s) => s.done).length;
  const firstName = user.fullName.split(" ")[0] || "";

  return (
    <>
      <PageHeader
        title={firstName ? `Olá, ${firstName}` : "Olá"}
        description={`Bem-vindo(a) ao Vendzen da ${membership.name}.`}
      />
      <Card>
        <CardHeader>
          <CardTitle>Primeiros passos</CardTitle>
          <CardDescription>
            {done} de {steps.length} concluídos. Os passos marcados como “em breve” chegam nas próximas versões.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3">
            {steps.map((s, i) => (
              <li key={s.key} className="flex items-start gap-3 rounded-md border p-3">
                {s.done ? (
                  <CheckCircle2Icon className="mt-0.5 size-5 text-green-600" aria-label="Concluído" />
                ) : (
                  <CircleIcon className="text-muted-foreground mt-0.5 size-5" aria-label="Pendente" />
                )}
                <div className="flex-1">
                  <p className="font-medium">
                    {i + 1}. {s.title} {!s.available ? <Badge variant="secondary">em breve</Badge> : null}
                  </p>
                  <p className="text-muted-foreground text-sm">{s.description}</p>
                </div>
                {s.available && !s.done && "href" in s ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href={s.href}>Fazer agora</Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </>
  );
}
