import Link from "next/link";
import { can } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { NewTaskForm, TaskList } from "@/components/crm/tasks";
import { EmptyState } from "@/components/crm/ui";
import { dueState } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listMemberOptions, orgPrefs } from "@/server/services/crm-common";
import { listTasks, type TaskRow } from "@/server/services/tasks";

export const metadata = { title: "Tarefas" };

const SCOPES = [
  { value: "mine", label: "Minhas" },
  { value: "unassigned", label: "Sem responsável" },
  { value: "all", label: "Todas" },
] as const;

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ scope?: string; status?: string }> }) {
  const { ctx, user } = await requireOrg("tasks.read");
  const sp = await searchParams;
  const scope = SCOPES.some((s) => s.value === sp.scope) ? (sp.scope as "mine" | "unassigned" | "all") : "mine";
  const status = sp.status === "done" ? "done" : "open";
  const [tasks, members, prefs] = await Promise.all([
    listTasks(ctx, { scope, status, limit: 300 }),
    listMemberOptions(ctx),
    orgPrefs(ctx),
  ]);
  const canWrite = can(ctx.role, "tasks.write");

  const groups: Array<{ title: string; items: TaskRow[] }> =
    status === "done"
      ? [{ title: "Concluídas recentemente", items: tasks }]
      : [
          { title: "Atrasadas", items: tasks.filter((t) => dueState(t.due_at, prefs.timezone) === "overdue") },
          { title: "Hoje", items: tasks.filter((t) => dueState(t.due_at, prefs.timezone) === "today") },
          { title: "Próximas", items: tasks.filter((t) => dueState(t.due_at, prefs.timezone) === "future") },
          { title: "Sem prazo", items: tasks.filter((t) => !t.due_at) },
        ].filter((g) => g.items.length);

  const href = (s: string, st: string) => `/crm/tarefas?scope=${s}&status=${st}`;

  return (
    <div className="grid gap-4">
      <PageHeader title="Tarefas" description="Follow-ups da equipe. Tarefas recorrentes geram a próxima ao serem concluídas." />
      <div className="flex flex-wrap items-center gap-4">
        <nav aria-label="De quem" className="bg-muted flex w-fit gap-0.5 rounded-lg p-0.5">
          {SCOPES.map((s) => (
            <Button key={s.value} asChild size="sm" variant={scope === s.value ? "tabActive" : "tab"}>
              <Link href={href(s.value, status)} aria-current={scope === s.value ? "page" : undefined}>
                {s.label}
              </Link>
            </Button>
          ))}
        </nav>
        <nav aria-label="Situação" className="bg-muted flex w-fit gap-0.5 rounded-lg p-0.5">
          <Button asChild size="sm" variant={status === "open" ? "tabActive" : "tab"}>
            <Link href={href(scope, "open")} aria-current={status === "open" ? "page" : undefined}>
              Abertas
            </Link>
          </Button>
          <Button asChild size="sm" variant={status === "done" ? "tabActive" : "tab"}>
            <Link href={href(scope, "done")} aria-current={status === "done" ? "page" : undefined}>
              Concluídas
            </Link>
          </Button>
        </nav>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="grid content-start gap-4">
          {groups.length ? (
            groups.map((g) => (
              <Card key={g.title}>
                <CardHeader>
                  <CardTitle className={g.title === "Atrasadas" ? "text-destructive" : undefined}>
                    {g.title} <span className="text-muted-foreground text-sm font-normal">({g.items.length})</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <TaskList tasks={g.items} timezone={prefs.timezone} canWrite={canWrite} showLinks />
                </CardContent>
              </Card>
            ))
          ) : (
            <EmptyState title={status === "open" ? "Nada pendente por aqui 🎉" : "Nenhuma tarefa concluída"} />
          )}
        </div>
        {canWrite ? (
          <Card className="content-start">
            <CardHeader>
              <CardTitle>Nova tarefa</CardTitle>
            </CardHeader>
            <CardContent>
              <NewTaskForm members={members} canAssign={can(ctx.role, "leads.assign")} currentUserId={user.id} />
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
