import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { COLORS, COLOR_LABELS, TASK_PRIORITY_LABELS, isAppError, uuidSchema } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, Field, FormDialog, SelectField, SubmitButton } from "@/components/form";
import { colorOf } from "@/components/crm/ui";
import { requireOrg } from "@/server/session";
import { getPipelineSettings } from "@/server/services/pipelines";
import {
  archiveLossReasonAction,
  archivePipelineAction,
  createLossReasonAction,
  createPlanAction,
  createStageAction,
  deletePlanAction,
  deleteStageAction,
  togglePlanAction,
  updatePipelineAction,
  updateStageAction,
} from "@/app/(app)/crm/actions";
import { StageOrder } from "./stage-order";

export const metadata = { title: "Configurar funil" };

type Stage = {
  id: string;
  name: string;
  color: string;
  win_probability: number;
  expected_days: number | null;
  is_won: boolean;
  is_lost: boolean;
  requires_human: boolean;
};

function StageFields({ stage }: { stage?: Stage }) {
  return (
    <>
      <Field label="Nome" name="name" defaultValue={stage?.name} required />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Tipo"
          name="kind"
          defaultValue={stage?.is_won ? "won" : stage?.is_lost ? "lost" : "open"}
          options={[
            { value: "open", label: "Em andamento" },
            { value: "won", label: "Fechamento: ganho" },
            { value: "lost", label: "Fechamento: perda" },
          ]}
        />
        <SelectField
          label="Cor"
          name="color"
          defaultValue={stage?.color ?? "gray"}
          options={COLORS.map((c) => ({ value: c, label: COLOR_LABELS[c] }))}
        />
        <Field
          label="Probabilidade de ganho (%)"
          name="win_probability"
          type="number"
          min={0}
          max={100}
          defaultValue={stage?.win_probability ?? 0}
          hint="Usada na previsão ponderada."
        />
        <Field label="Prazo esperado (dias)" name="expected_days" type="number" min={1} defaultValue={stage?.expected_days ?? ""} hint="Opcional." />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="requires_human" defaultChecked={stage?.requires_human} className="size-4" />
        Exige atendimento humano (a IA passa a conversa para a equipe nesta etapa)
      </label>
    </>
  );
}

export default async function PipelineSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("pipelines.manage");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const { pipeline, stages, lossReasons, plans } = await getPipelineSettings(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const v = pipeline.vocabulary;
  const ids = stages.map((s) => s.id);
  const stageName = Object.fromEntries(stages.map((s) => [s.id, s.name]));

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/configuracoes/funis">
            <ArrowLeftIcon /> Funis
          </Link>
        </Button>
      </div>
      <PageHeader
        title={pipeline.name}
        description={pipeline.archived_at ? "Arquivado: não aparece no quadro." : undefined}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href={`/crm/funil/${pipeline.slug}`}>Abrir quadro</Link>
            </Button>
            {!pipeline.is_default ? (
              <ActionForm action={archivePipelineAction} toastErrors>
                <input type="hidden" name="id" value={pipeline.id} />
                <input type="hidden" name="archived" value={pipeline.archived_at ? "false" : "true"} />
                <SubmitButton size="sm" variant="ghost">
                  {pipeline.archived_at ? "Reativar" : "Arquivar"}
                </SubmitButton>
              </ActionForm>
            ) : null}
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Nome e vocabulário</CardTitle>
          <CardDescription>Os termos aparecem no quadro, nos botões e (nas próximas fases) nas mensagens da IA.</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={updatePipelineAction} className="grid max-w-2xl gap-4">
            <input type="hidden" name="id" value={pipeline.id} />
            <Field label="Nome" name="name" defaultValue={pipeline.name} required />
            <div className="grid gap-4 sm:grid-cols-4">
              <Field label="Um lead se chama" name="lead_singular" defaultValue={v.lead_singular} />
              <Field label="No plural" name="lead_plural" defaultValue={v.lead_plural} />
              <Field label="Ganho" name="won" defaultValue={v.won} />
              <Field label="Perda" name="lost" defaultValue={v.lost} />
            </div>
            {!pipeline.is_default ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="is_default" className="size-4" /> Tornar o funil padrão
              </label>
            ) : (
              <p className="text-muted-foreground text-sm">Este é o funil padrão (abre primeiro e recebe os leads novos do WhatsApp).</p>
            )}
            <div>
              <SubmitButton size="sm">Salvar</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Etapas</CardTitle>
            <CardDescription>Na ordem em que aparecem no quadro. Novas etapas entram antes das de fechamento.</CardDescription>
          </div>
          <FormDialog
            action={createStageAction}
            title="Nova etapa"
            trigger={
              <>
                <PlusIcon /> Etapa
              </>
            }
            triggerSize="sm"
            triggerVariant="outline"
            submitLabel="Criar"
          >
            <input type="hidden" name="pipeline_id" value={pipeline.id} />
            <StageFields />
          </FormDialog>
        </CardHeader>
        <CardContent>
          <ol className="divide-y">
            {stages.map((s, i) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-2">
                <StageOrder pipelineId={pipeline.id} ids={ids} index={i} name={s.name} />
                <span className={`size-2.5 rounded-full ${colorOf(s.color).dot}`} aria-hidden />
                <span className="font-medium">{s.name}</span>
                {s.is_won ? <Badge className="bg-green-700 text-white">Ganho</Badge> : null}
                {s.is_lost ? <Badge variant="destructive">Perda</Badge> : null}
                {s.requires_human ? <Badge variant="outline">Humano</Badge> : null}
                <span className="text-muted-foreground text-sm">
                  {s.win_probability}% · {s.leads} {s.leads === 1 ? "lead" : "leads"}
                </span>
                <span className="ml-auto flex gap-1">
                  <FormDialog
                    action={updateStageAction}
                    title={`Editar ${s.name}`}
                    trigger={
                      <>
                        <PencilIcon /> <span className="sr-only">Editar {s.name}</span>
                      </>
                    }
                    triggerSize="icon-sm"
                    triggerVariant="ghost"
                  >
                    <input type="hidden" name="id" value={s.id} />
                    <input type="hidden" name="pipeline_id" value={pipeline.id} />
                    <StageFields stage={s} />
                  </FormDialog>
                  <FormDialog
                    action={deleteStageAction}
                    title={`Remover ${s.name}`}
                    description={s.leads ? `Esta etapa tem ${s.leads} lead(s): escolha para onde movê-los.` : "A etapa está vazia."}
                    trigger={
                      <>
                        <Trash2Icon /> <span className="sr-only">Remover {s.name}</span>
                      </>
                    }
                    triggerSize="icon-sm"
                    triggerVariant="ghost"
                    submitLabel="Remover"
                  >
                    <input type="hidden" name="id" value={s.id} />
                    <input type="hidden" name="pipeline_id" value={pipeline.id} />
                    {s.leads ? (
                      <SelectField
                        label="Mover os leads para"
                        name="move_to"
                        options={stages.filter((o) => o.id !== s.id).map((o) => ({ value: o.id, label: o.name }))}
                      />
                    ) : null}
                  </FormDialog>
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Motivos de perda</CardTitle>
            <CardDescription>Pedidos ao mover um lead para a etapa de perda.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ul className="grid gap-1 text-sm">
              {lossReasons.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2">
                  <span className={r.archived_at ? "text-muted-foreground line-through" : undefined}>
                    {r.name}
                    {r.pipeline_id ? <span className="text-muted-foreground text-xs"> · só neste funil</span> : null}
                  </span>
                  <form action={archiveLossReasonAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="pipeline_id" value={pipeline.id} />
                    <input type="hidden" name="archived" value={r.archived_at ? "false" : "true"} />
                    <Button type="submit" variant="ghost" size="sm" className="h-7">
                      {r.archived_at ? "Reativar" : "Arquivar"}
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
            <ActionForm action={createLossReasonAction} resetOnSuccess className="grid gap-2">
              <input type="hidden" name="pipeline_id" value={pipeline.id} />
              <Field label="Novo motivo" name="name" placeholder="Ex.: Achou caro" />
              <SelectField
                label="Vale para"
                name="scope"
                defaultValue="all"
                options={[
                  { value: "all", label: "Todos os funis" },
                  { value: "pipeline", label: "Só este funil" },
                ]}
              />
              <div>
                <SubmitButton size="sm" variant="outline">
                  Adicionar
                </SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tarefas automáticas</CardTitle>
            <CardDescription>Criadas para o responsável quando um lead entra na etapa.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {plans.length ? (
              <ul className="grid gap-2 text-sm">
                {plans.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <span className={`flex-1 ${p.active ? "" : "text-muted-foreground line-through"}`}>
                      <strong>{stageName[p.stage_id]}</strong>: {p.title}{" "}
                      <span className="text-muted-foreground text-xs">
                        (prazo {p.due_in_days === 0 ? "no mesmo dia" : `+${p.due_in_days} dia(s)`}, {TASK_PRIORITY_LABELS[p.priority].toLowerCase()})
                      </span>
                    </span>
                    <form action={togglePlanAction}>
                      <input type="hidden" name="id" value={p.id} />
                      <input type="hidden" name="pipeline_id" value={pipeline.id} />
                      <input type="hidden" name="active" value={p.active ? "false" : "true"} />
                      <Button type="submit" variant="ghost" size="sm" className="h-7">
                        {p.active ? "Pausar" : "Ativar"}
                      </Button>
                    </form>
                    <form action={deletePlanAction}>
                      <input type="hidden" name="id" value={p.id} />
                      <input type="hidden" name="pipeline_id" value={pipeline.id} />
                      <Button type="submit" variant="ghost" size="icon" className="size-7" aria-label={`Apagar tarefa automática ${p.title}`}>
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-sm">Nenhuma ainda.</p>
            )}
            <ActionForm action={createPlanAction} resetOnSuccess className="grid gap-2">
              <input type="hidden" name="pipeline_id" value={pipeline.id} />
              <SelectField label="Quando entrar em" name="stage_id" options={stages.map((s) => ({ value: s.id, label: s.name }))} />
              <Field label="Criar a tarefa" name="title" placeholder="Ex.: Enviar proposta" />
              <div className="grid grid-cols-2 gap-2">
                <Field label="Prazo (dias)" name="due_in_days" type="number" min={0} max={365} defaultValue={1} />
                <SelectField
                  label="Prioridade"
                  name="priority"
                  defaultValue="normal"
                  options={Object.entries(TASK_PRIORITY_LABELS).map(([value, label]) => ({ value, label }))}
                />
              </div>
              <div>
                <SubmitButton size="sm" variant="outline">
                  Adicionar
                </SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
