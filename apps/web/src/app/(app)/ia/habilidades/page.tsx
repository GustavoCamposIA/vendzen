import Link from "next/link";
import { PencilIcon, PlusIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, FormDialog } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { listSkills } from "@/server/services/skills";
import { deleteSkillAction, saveSkillAction } from "./actions";
import { SkillFields } from "./skill-fields";

export const metadata = { title: "Habilidades" };

export default async function SkillsPage() {
  const { ctx } = await requireOrg("ai.manage");
  const skills = await listSkills(ctx);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Habilidades"
        description="Blocos de instruções que vários agentes usam: escreva uma vez e ligue em quantos agentes quiser. Editar aqui muda todos os agentes que usam, sem publicar de novo."
        actions={
          <FormDialog
            action={saveSkillAction}
            title="Nova habilidade"
            trigger={
              <>
                <PlusIcon /> Nova habilidade
              </>
            }
            triggerSize="sm"
            submitLabel="Criar habilidade"
            wide
          >
            <SkillFields />
          </FormDialog>
        }
      />

      {skills.length === 0 ? (
        <EmptyState title="Nenhuma habilidade ainda" icon={SparklesIcon}>
          Crie habilidades como “Falar de preço”, “Objeção: está caro” ou “Pós-venda” e ligue nos agentes pela aba Habilidades de cada um.
        </EmptyState>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label="Habilidades">
          {skills.map((s) => (
            <li key={s.id}>
              <Card className={s.active ? "h-full" : "h-full opacity-70"}>
                <CardContent className="grid gap-2">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {s.name}
                        {s.active ? null : <Badge variant="secondary">Desativada</Badge>}
                      </p>
                      {s.description ? <p className="text-muted-foreground text-xs">{s.description}</p> : null}
                    </div>
                    <FormDialog
                      action={saveSkillAction}
                      title={`Editar “${s.name}”`}
                      description={s.agents.length ? `Muda na hora para: ${s.agents.map((a) => a.name).join(", ")}.` : undefined}
                      trigger={
                        <>
                          <PencilIcon /> <span className="sr-only">Editar {s.name}</span>
                        </>
                      }
                      triggerVariant="ghost"
                      triggerSize="sm"
                      wide
                    >
                      <SkillFields skill={s} />
                    </FormDialog>
                    {s.agents.length === 0 ? (
                      <ActionForm action={deleteSkillAction} toastErrors>
                        <input type="hidden" name="id" value={s.id} />
                        <ConfirmSubmit size="sm" variant="ghost" message={`Apagar a habilidade “${s.name}”?`} aria-label={`Apagar ${s.name}`}>
                          <Trash2Icon />
                        </ConfirmSubmit>
                      </ActionForm>
                    ) : null}
                  </div>
                  <pre className="bg-muted/60 max-h-40 overflow-auto rounded p-2 text-xs whitespace-pre-wrap">{s.instructions}</pre>
                  <p className="text-muted-foreground text-xs">
                    {s.agents.length ? (
                      <>
                        Usada por:{" "}
                        {s.agents.map((a, i) => (
                          <span key={a.id}>
                            {i ? ", " : ""}
                            <Link href={`/ia/agentes/${a.id}`} className="text-primary underline-offset-4 hover:underline">
                              {a.name}
                            </Link>
                            {a.live ? "" : " (rascunho)"}
                          </span>
                        ))}
                      </>
                    ) : (
                      "Nenhum agente usa ainda."
                    )}
                  </p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
