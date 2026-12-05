import Link from "next/link";
import { CheckIcon, RepeatIcon, Trash2Icon } from "lucide-react";
import { RECURRENCE_PRESETS, TASK_PRIORITY_LABELS, describeRecurrence } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ActionForm, Field, SelectField, SubmitButton, TextareaField } from "@/components/form";
import { dueState, formatDateTime } from "@/lib/datetime";
import { createTaskAction, deleteTaskAction, toggleTaskAction } from "@/app/(app)/crm/actions";
import type { MemberOption } from "@/server/services/crm-common";

type Task = {
  id: string;
  title: string;
  due_at: Date | string | null;
  priority: string;
  status: string;
  recurrence: string | null;
  assignee_name?: string | null;
  lead_id?: string | null;
  lead_title?: string | null;
  contact_id?: string | null;
  contact_name?: string | null;
};

const PRIORITY_STYLE: Record<string, string> = {
  urgent: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100",
  high: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
};

/** Lista de tarefas com concluir/reabrir e apagar. */
export function TaskList({
  tasks,
  timezone,
  canWrite,
  leadId,
  showLinks = false,
}: {
  tasks: Task[];
  timezone: string;
  canWrite: boolean;
  leadId?: string;
  showLinks?: boolean;
}) {
  if (!tasks.length) return <p className="text-muted-foreground text-sm">Nenhuma tarefa.</p>;
  return (
    <ul className="divide-border/70 divide-y">
      {tasks.map((t) => {
        const done = t.status === "done";
        const due = done ? "none" : dueState(t.due_at, timezone);
        return (
          <li key={t.id} className="hover:bg-muted/40 -mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors">
            <form action={toggleTaskAction}>
              <input type="hidden" name="id" value={t.id} />
              <input type="hidden" name="done" value={done ? "false" : "true"} />
              {leadId || t.lead_id ? <input type="hidden" name="lead_id" value={leadId ?? t.lead_id ?? ""} /> : null}
              <Button
                type="submit"
                variant="outline"
                size="icon"
                className={`size-5 rounded-full ${done ? "bg-primary text-primary-foreground border-primary" : "hover:border-primary"}`}
                disabled={!canWrite}
                aria-label={done ? `Reabrir: ${t.title}` : `Concluir: ${t.title}`}
              >
                {done ? <CheckIcon className="size-3" /> : null}
              </Button>
            </form>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${done ? "text-muted-foreground line-through" : "font-medium"}`}>{t.title}</p>
              <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                {t.due_at ? (
                  <span className={due === "overdue" ? "text-destructive font-medium" : due === "today" ? "text-amber-700 dark:text-amber-400" : ""}>
                    {due === "overdue" ? "Atrasada · " : due === "today" ? "Hoje · " : ""}
                    {formatDateTime(t.due_at, timezone)}
                  </span>
                ) : (
                  <span>Sem prazo</span>
                )}
                {t.assignee_name ? <span>· {t.assignee_name}</span> : <span>· sem responsável</span>}
                {t.recurrence ? (
                  <span className="flex items-center gap-0.5">
                    · <RepeatIcon className="size-3" aria-hidden /> {describeRecurrence(t.recurrence)}
                  </span>
                ) : null}
                {showLinks && t.lead_id ? (
                  <Link className="underline" href={`/crm/leads/${t.lead_id}`}>
                    · {t.lead_title}
                  </Link>
                ) : showLinks && t.contact_id ? (
                  <Link className="underline" href={`/crm/contatos/${t.contact_id}`}>
                    · {t.contact_name}
                  </Link>
                ) : null}
              </p>
            </div>
            {t.priority !== "normal" && t.priority !== "low" ? (
              <Badge className={PRIORITY_STYLE[t.priority]}>{TASK_PRIORITY_LABELS[t.priority as keyof typeof TASK_PRIORITY_LABELS]}</Badge>
            ) : null}
            {canWrite ? (
              <form action={deleteTaskAction}>
                <input type="hidden" name="id" value={t.id} />
                {leadId || t.lead_id ? <input type="hidden" name="lead_id" value={leadId ?? t.lead_id ?? ""} /> : null}
                <Button type="submit" variant="ghost" size="icon" className="size-7" aria-label={`Apagar tarefa: ${t.title}`}>
                  <Trash2Icon className="size-3.5" />
                </Button>
              </form>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Formulário de nova tarefa (vinculada a lead/contato opcionalmente). */
export function NewTaskForm({
  leadId,
  contactId,
  members,
  canAssign,
  currentUserId,
}: {
  leadId?: string;
  contactId?: string;
  members: MemberOption[];
  canAssign: boolean;
  currentUserId: string;
}) {
  return (
    <ActionForm action={createTaskAction} resetOnSuccess className="grid gap-3">
      {leadId ? <input type="hidden" name="lead_id" value={leadId} /> : null}
      {contactId ? <input type="hidden" name="contact_id" value={contactId} /> : null}
      <Field label="Tarefa" name="title" required placeholder="Ex.: Ligar para confirmar" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Prazo" name="due_at" type="datetime-local" />
        <SelectField
          label="Prioridade"
          name="priority"
          defaultValue="normal"
          options={Object.entries(TASK_PRIORITY_LABELS).map(([value, label]) => ({ value, label }))}
        />
        {canAssign ? (
          <SelectField
            label="Responsável"
            name="assignee_user_id"
            defaultValue={currentUserId}
            placeholder="Sem responsável"
            options={members.map((m) => ({ value: m.id, label: m.name }))}
          />
        ) : null}
        <SelectField label="Repetir" name="recurrence" defaultValue="" options={RECURRENCE_PRESETS.map((p) => ({ value: p.value, label: p.label }))} />
      </div>
      <TextareaField label="Detalhes (opcional)" name="description" rows={2} />
      <div>
        <SubmitButton size="sm">Adicionar tarefa</SubmitButton>
      </div>
    </ActionForm>
  );
}
