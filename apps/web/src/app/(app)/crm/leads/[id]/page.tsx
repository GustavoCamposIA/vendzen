import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, PaperclipIcon, Trash2Icon } from "lucide-react";
import { can, formatPhone, isAppError, uuidSchema } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit, Field, SelectField, SubmitButton, TextareaField } from "@/components/form";
import { CompanyPicker } from "@/components/crm/pickers";
import { NewTaskForm, TaskList } from "@/components/crm/tasks";
import {
  ACTOR_KIND_LABELS,
  CustomFieldInputs,
  CustomFieldValues,
  LeadStatusBadge,
  StageBadge,
  TagList,
  centsToInput,
  money,
} from "@/components/crm/ui";
import { formatDateOnly, formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listMemberOptions, orgPrefs } from "@/server/services/crm-common";
import { getLead } from "@/server/services/leads";
import { listProposals } from "@/server/services/proposals";
import { ProposalsCard } from "@/components/crm/proposals-card";
import {
  addNoteAction,
  claimLeadAction,
  deleteAttachmentAction,
  deleteLeadAction,
  deleteNoteAction,
  updateLeadAction,
  uploadAttachmentAction,
} from "../../actions";
import { AttachmentLink, StageForm } from "./lead-client";

export const metadata = { title: "Lead" };

function describeActivity(
  a: { kind: string; payload: unknown },
  names: { stages: Record<string, string>; reasons: Record<string, string>; members: Record<string, string> },
  currency: string,
  timeZone: string,
): string {
  const p = (a.payload ?? {}) as Record<string, string | null>;
  switch (a.kind) {
    case "created":
      return `Criado em ${names.stages[p.stage_id ?? ""] ?? "uma etapa"}`;
    case "stage_changed":
      return `Etapa: ${names.stages[p.from ?? ""] ?? "?"} → ${names.stages[p.to ?? ""] ?? "?"}`;
    case "won":
      return "Marcado como ganho";
    case "lost":
      return `Marcado como perdido${p.lost_reason_id ? ` (${names.reasons[p.lost_reason_id] ?? "motivo"})` : ""}${p.note ? `: ${p.note}` : ""}`;
    case "reopened":
      return "Reaberto";
    case "owner_changed":
      return `Responsável: ${p.from ? (names.members[p.from] ?? "alguém") : "ninguém"} → ${p.to ? (names.members[p.to] ?? "alguém") : "ninguém"}`;
    case "value_changed":
      return `Valor: ${money(p.from, p.currency ?? currency)} → ${money(p.to, p.currency ?? currency)}`;
    case "note_added":
      return `Nota: “${p.excerpt ?? ""}”`;
    case "attachment_added":
      return `Anexo: ${p.file_name ?? ""}`;
    case "task_completed":
      return `Tarefa concluída: ${p.title ?? ""}`;
    case "booking_scheduled":
    case "booking_rescheduled":
    case "booking_cancelled":
    case "booking_no_show":
    case "booking_done": {
      const what = {
        booking_scheduled: "Reunião marcada",
        booking_rescheduled: "Reunião remarcada",
        booking_cancelled: "Reunião cancelada",
        booking_no_show: "Não compareceu à reunião",
        booking_done: "Reunião realizada",
      }[a.kind];
      return `${what}: ${p.title ?? ""}${p.starts_at ? ` (${formatDateTime(p.starts_at, timeZone)})` : ""}`;
    }
    case "followup_started":
      return `Follow-up “${p.flow ?? ""}” começou`;
    case "followup_step_sent":
      return `Follow-up “${p.flow ?? ""}”: passo ${p.step ?? "?"} enviado`;
    case "followup_replied":
      return `Respondeu ao follow-up “${p.flow ?? ""}”`;
    case "followup_finished":
      return `Follow-up “${p.flow ?? ""}” terminou sem resposta`;
    case "followup_stopped":
      return `Follow-up “${p.flow ?? ""}” parado${p.note ? `: ${p.note}` : ""}`;
    case "proposal_sent":
    case "proposal_accepted":
    case "proposal_declined":
    case "proposal_expired": {
      const what = { proposal_sent: "Proposta enviada", proposal_accepted: "Proposta aceita", proposal_declined: "Proposta recusada", proposal_expired: "Proposta vencida" }[a.kind];
      return `${what}: #${p.number ?? "?"}${p.total_cents !== undefined ? ` (${money(p.total_cents, p.currency ?? currency)})` : ""}`;
    }
    default:
      return a.kind;
  }
}

function fileSize(bytes: string | number) {
  const n = Number(bytes);
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, user } = await requireOrg("leads.read");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const data = await getLead(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const [members, prefs, proposals] = await Promise.all([listMemberOptions(ctx), orgPrefs(ctx), listProposals(ctx, { leadId: id })]);
  const { lead, contact, company, stages, lossReasons, activities, notes, attachments, tasks, defs } = data;
  const v = lead.vocabulary;
  const canWrite = can(ctx.role, "leads.write");
  const canAssign = can(ctx.role, "leads.assign");
  const isManager = can(ctx.role, "leads.delete");
  const memberNames = Object.fromEntries(members.map((m) => [m.id, m.name]));
  const custom = (lead.custom_fields ?? {}) as Record<string, unknown>;

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={`/crm/funil/${lead.pipeline_slug}`}>
            <ArrowLeftIcon /> {lead.pipeline_name}
          </Link>
        </Button>
      </div>
      <PageHeader
        title={lead.title}
        description={`${v.lead_singular} de ${contact?.name ?? "contato"} · criado em ${formatDateTime(lead.created_at, prefs.timezone)}`}
        actions={
          <>
            {canWrite && !lead.owner_user_id ? (
              <ActionForm action={claimLeadAction} toastErrors>
                <input type="hidden" name="id" value={lead.id} />
                <SubmitButton size="sm" variant="outline">
                  Assumir
                </SubmitButton>
              </ActionForm>
            ) : null}
            {isManager ? (
              <ActionForm action={deleteLeadAction} toastErrors>
                <input type="hidden" name="id" value={lead.id} />
                <input type="hidden" name="pipeline_slug" value={lead.pipeline_slug} />
                <ConfirmSubmit size="sm" variant="ghost" message={`Apagar “${lead.title}”? Não dá para desfazer.`}>
                  <Trash2Icon /> Apagar
                </ConfirmSubmit>
              </ActionForm>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <LeadStatusBadge status={lead.status} vocabulary={v} />
        <StageBadge name={lead.stage_name} color={lead.stage_color} />
        <span className="font-semibold tabular-nums">{money(lead.value_cents, lead.currency)}</span>
        {lead.recurring_cents ? (
          <span className="text-muted-foreground">
            + {money(lead.recurring_cents, lead.currency)}/{lead.recurring_interval === "year" ? "ano" : "mês"}
          </span>
        ) : null}
        <span className="text-muted-foreground">Responsável: {lead.owner_name ?? "ninguém"}</span>
        {lead.expected_close_at ? <span className="text-muted-foreground">Previsão: {formatDateOnly(lead.expected_close_at)}</span> : null}
        <TagList tags={lead.tags} />
      </div>
      {lead.status === "lost" && (lead.lost_reason_name || lead.lost_reason_note) ? (
        <p className="text-sm">
          <span className="font-medium">Motivo da perda:</span> {lead.lost_reason_name ?? "—"}
          {lead.lost_reason_note ? ` — ${lead.lost_reason_note}` : ""}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Etapa</CardTitle>
            </CardHeader>
            <CardContent>
              <StageForm
                leadId={lead.id}
                stageId={lead.stage_id}
                stages={stages}
                lossReasons={lossReasons}
                disabled={!canWrite}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notas</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {canWrite ? (
                <ActionForm action={addNoteAction} resetOnSuccess className="grid gap-2">
                  <input type="hidden" name="id" value={lead.id} />
                  <TextareaField label="Nova nota" name="body" rows={3} placeholder="O que aconteceu? Combinados, objeções, próximos passos…" />
                  <div>
                    <SubmitButton size="sm">Salvar nota</SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {notes.length ? (
                <ul className="grid gap-3">
                  {notes.map((n) => (
                    <li key={n.id} className="rounded-lg border p-3">
                      <p className="text-sm whitespace-pre-wrap">{n.body}</p>
                      <div className="text-muted-foreground mt-2 flex items-center justify-between text-xs">
                        <span>
                          {n.author_name ?? "—"} · {formatDateTime(n.created_at, prefs.timezone)}
                        </span>
                        {canWrite && (n.author_id === user.id || isManager) ? (
                          <form action={deleteNoteAction}>
                            <input type="hidden" name="id" value={lead.id} />
                            <input type="hidden" name="note_id" value={n.id} />
                            <ConfirmSubmit variant="ghost" size="sm" className="h-6" message="Apagar esta nota?">
                              Apagar
                            </ConfirmSubmit>
                          </form>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhuma nota ainda.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Histórico</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="grid gap-3 border-l pl-4">
                {activities.map((a) => (
                  <li key={a.id} className="relative text-sm">
                    <span className="bg-muted-foreground absolute top-1.5 -left-[21px] size-2 rounded-full" aria-hidden />
                    <p>{describeActivity(a, { stages: data.stageNames, reasons: data.reasonNames, members: memberNames }, prefs.currency, prefs.timezone)}</p>
                    <p className="text-muted-foreground text-xs">
                      {formatDateTime(a.occurred_at, prefs.timezone)} ·{" "}
                      {a.actor_kind === "user"
                        ? (a.actor_name ?? "Usuário")
                        : a.actor_kind === "automation" && a.rule_name
                          ? `${ACTOR_KIND_LABELS.automation}: ${a.rule_name}`
                          : ACTOR_KIND_LABELS[a.actor_kind] || a.actor_kind}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Contato</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-sm">
              {contact ? (
                <>
                  <Link href={`/crm/contatos/${contact.id}`} className="font-medium underline-offset-4 hover:underline">
                    {contact.name}
                  </Link>
                  {contact.phone_e164 ? <span>{formatPhone(contact.phone_e164)}</span> : null}
                  {contact.email ? <span>{contact.email}</span> : null}
                  {contact.blocked_at ? <span className="text-destructive">Contato bloqueado</span> : null}
                </>
              ) : (
                <span className="text-muted-foreground">Contato fora da sua carteira.</span>
              )}
              {company ? (
                <Link href={`/crm/empresas/${company.id}`} className="text-muted-foreground mt-2 underline-offset-4 hover:underline">
                  {company.name}
                </Link>
              ) : null}
            </CardContent>
          </Card>

          {contact ? <ProposalsCard proposals={proposals} contactId={contact.id} leadId={lead.id} canCreate={can(ctx.role, "proposals.write")} /> : null}

          <Card>
            <CardHeader>
              <CardTitle>Tarefas</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <TaskList tasks={tasks} timezone={prefs.timezone} canWrite={canWrite} leadId={lead.id} />
              {canWrite ? (
                <details>
                  <summary className="cursor-pointer text-sm font-medium">Nova tarefa</summary>
                  <div className="mt-3">
                    <NewTaskForm leadId={lead.id} members={members} canAssign={canAssign} currentUserId={user.id} />
                  </div>
                </details>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Anexos</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {attachments.length ? (
                <ul className="grid gap-2">
                  {attachments.map((f) => (
                    <li key={f.id} className="flex items-center justify-between gap-2 text-sm">
                      <div className="min-w-0">
                        <AttachmentLink id={f.id} name={f.file_name} />
                        <p className="text-muted-foreground text-xs">
                          {fileSize(f.size_bytes)} · {f.uploader_name ?? "—"}
                        </p>
                      </div>
                      {canWrite && (f.uploaded_by === user.id || isManager) ? (
                        <form action={deleteAttachmentAction}>
                          <input type="hidden" name="id" value={lead.id} />
                          <input type="hidden" name="attachment_id" value={f.id} />
                          <ConfirmSubmit variant="ghost" size="icon" className="size-7" message={`Apagar ${f.file_name}?`} aria-label={`Apagar ${f.file_name}`}>
                            <Trash2Icon className="size-3.5" />
                          </ConfirmSubmit>
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhum arquivo.</p>
              )}
              {canWrite ? (
                <ActionForm action={uploadAttachmentAction} resetOnSuccess className="grid gap-2">
                  <input type="hidden" name="id" value={lead.id} />
                  <Field label="Enviar arquivo (até 20 MB)" name="file" type="file" />
                  <div>
                    <SubmitButton size="sm" variant="outline" pendingLabel="Enviando…">
                      <PaperclipIcon /> Anexar
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Detalhes</CardTitle>
            </CardHeader>
            <CardContent>
              {canWrite ? (
                <ActionForm action={updateLeadAction} className="grid gap-4">
                  <input type="hidden" name="id" value={lead.id} />
                  <Field label="Título" name="title" defaultValue={lead.title} required />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Valor" name="value" inputMode="decimal" defaultValue={centsToInput(lead.value_cents)} />
                    <Field label="Previsão de fechamento" name="expected_close_at" type="date" defaultValue={lead.expected_close_at ?? ""} />
                    <Field label="Recorrente" name="recurring" inputMode="decimal" defaultValue={centsToInput(lead.recurring_cents)} placeholder="Opcional" />
                    <SelectField
                      label="Periodicidade"
                      name="recurring_interval"
                      defaultValue={lead.recurring_interval ?? "month"}
                      options={[
                        { value: "month", label: "Mensal" },
                        { value: "year", label: "Anual" },
                      ]}
                    />
                  </div>
                  {canAssign ? (
                    <SelectField
                      label="Responsável"
                      name="owner_user_id"
                      defaultValue={lead.owner_user_id ?? ""}
                      placeholder="Sem responsável"
                      options={members.map((m) => ({ value: m.id, label: m.name }))}
                    />
                  ) : null}
                  <CompanyPicker initial={company ? { id: company.id, name: company.name } : null} />
                  <Field label="Etiquetas" name="tags" defaultValue={lead.tags.join(", ")} hint="Separe por vírgula." />
                  <CustomFieldInputs defs={defs} values={custom} />
                  <div>
                    <SubmitButton size="sm">Salvar</SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <CustomFieldValues defs={defs} values={custom} />
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
