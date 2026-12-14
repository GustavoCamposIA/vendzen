import Link from "next/link";
import { ArrowLeftIcon, InfoIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { getPackage, hubOverview, lastAnswers } from "@/server/services/agent-packages";
import { InstallForm } from "./install-form";

export const metadata = { title: "Instalar pacote" };

export default async function InstallPackagePage({ params }: { params: Promise<{ pacote: string }> }) {
  const { ctx } = await requireOrg("ai.manage");
  const { pacote } = await params;
  const pkg = getPackage(pacote);
  const [previous, hub] = await Promise.all([lastAnswers(ctx, pkg.key), hubOverview(ctx)]);
  const questions = pkg.questions.map((q) => ({ ...q, value: previous?.[q.key] ?? q.defaultValue ?? "" }));

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/ia/hub">
            <ArrowLeftIcon /> Hub de modelos
          </Link>
        </Button>
      </div>
      <PageHeader title={`Instalar: ${pkg.name}`} description="Responda sobre a clínica. As respostas viram as instruções dos agentes e as perguntas frequentes; dá para editar tudo depois." />

      {previous ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>Este pacote já foi instalado. Instalar de novo cria outra equipe de agentes (com nomes numerados); os atuais ficam como estão.</AlertDescription>
        </Alert>
      ) : null}
      {!hub.hasCredential ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>
            A clínica ainda não tem chave de IA. Dá para instalar agora; os agentes só respondem depois que a chave for cadastrada em{" "}
            <Link href="/configuracoes/ia" className="underline">
              IA (chave e modelo)
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Dados da clínica</CardTitle>
            <CardDescription>Os campos com * são obrigatórios. O agente só fala de preço que estiver aqui.</CardDescription>
          </CardHeader>
          <CardContent>
            <InstallForm packageKey={pkg.key} questions={questions} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">O que será criado</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <div>
              <p className="font-medium">{pkg.agents.length} agentes (rascunho)</p>
              <ul className="text-muted-foreground mt-1 grid gap-1">
                {pkg.agents.map((a) => (
                  <li key={a.key}>
                    <span className="text-foreground">{a.name}:</span> {a.description}
                  </li>
                ))}
              </ul>
            </div>
            <p>
              <span className="font-medium">Triagem</span> <span className="text-muted-foreground">que escolhe o agente na primeira mensagem.</span>
            </p>
            <p>
              <span className="font-medium">Agenda:</span> <span className="text-muted-foreground">{pkg.eventTypes.map((t) => `${t.name} (${t.duration_minutes} min)`).join(" e ")}, presencial, com lembrete na véspera pedindo confirmação.</span>
            </p>
            <p>
              <span className="font-medium">Perguntas frequentes</span> <span className="text-muted-foreground">montadas com as suas respostas.</span>
            </p>
            <div>
              <p className="font-medium">Follow-ups (pausados)</p>
              <ul className="text-muted-foreground mt-1 grid gap-1">
                {pkg.followups.map((f) => (
                  <li key={f.key}>
                    <span className="text-foreground">{f.name}:</span> {f.description}
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-muted-foreground text-xs">
              Liga também as regras de saúde da empresa: sem diagnóstico, sem falar de dose, sem prometer resultado e com encaminhamento de urgência.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
