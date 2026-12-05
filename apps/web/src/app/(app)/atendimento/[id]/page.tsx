import Link from "next/link";
import { notFound } from "next/navigation";
import { PlusIcon } from "lucide-react";
import { can, formatPhone, isAppError, uuidSchema } from "@vendzen/core";
import { Field, FormDialog, SelectField } from "@/components/form";
import { ContactPicker } from "@/components/crm/pickers";
import { LeadStatusBadge, money } from "@/components/crm/ui";
import { Initials } from "@/components/surfaces";
import { InboxLayout, parseInboxSearch, type InboxSearch } from "@/components/inbox/inbox-layout";
import { Thread } from "@/components/inbox/thread";
import { ConversationFollowupPanel } from "@/components/followups/conversation-followup";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { aiRunsByMessage, conversationAiState, listActiveAgents } from "@/server/services/ai";
import { getConversation, listMessages } from "@/server/services/conversations";
import { conversationFollowup } from "@/server/services/followups";
import { contactOptOut } from "@/server/services/opt-outs";
import { listPipelines } from "@/server/services/pipelines";
import { listQuickReplies } from "@/server/services/quick-replies";
import { listAttendants, listSectors } from "@/server/services/sectors";
import { createLeadAction } from "../../crm/actions";

export const metadata = { title: "Conversa" };

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<InboxSearch>;
}) {
  const { ctx, user } = await requireOrg("inbox.read");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const sp = await searchParams;
  const filters = parseInboxSearch(sp);
  const conversation = await getConversation(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const canReply = can(ctx.role, "inbox.reply");
  const canToggleAi = can(ctx.role, "conversation.ai_toggle");
  const [page, prefs, pipelines, sectors, attendants, quickReplies, optOut, aiAgents, aiState, aiRuns, followup] = await Promise.all([
    listMessages(ctx, id, { limit: 50 }),
    orgPrefs(ctx),
    can(ctx.role, "leads.write") ? listPipelines(ctx) : Promise.resolve([]),
    canReply ? listSectors(ctx) : Promise.resolve([]),
    canReply ? listAttendants(ctx) : Promise.resolve([]),
    canReply ? listQuickReplies(ctx) : Promise.resolve([]),
    contactOptOut(ctx, conversation.contact_id),
    canToggleAi ? listActiveAgents(ctx) : Promise.resolve([]),
    conversationAiState(ctx, id),
    aiRunsByMessage(ctx, id),
    conversationFollowup(ctx, id),
  ]);
  const backParams = new URLSearchParams(Object.entries(sp).filter(([k, v]) => k !== "cursor" && typeof v === "string" && v) as [string, string][]);
  const backHref = backParams.size ? `/atendimento?${backParams}` : "/atendimento";

  return (
    <InboxLayout ctx={ctx} filters={filters} activeId={id}>
      <Thread
        conversation={conversation}
        messages={page.items}
        notes={page.notes}
        events={page.events}
        beforeCursor={page.before_cursor}
        timezone={prefs.timezone}
        orgName={prefs.name}
        userId={user.id}
        userName={user.fullName || user.email}
        canReply={canReply}
        canRevokeOptOut={can(ctx.role, "opt_outs.revoke")}
        canRevokeAny={can(ctx.role, "inbox.assign")}
        sectors={sectors.map((s) => ({ id: s.id, name: s.name }))}
        attendants={attendants.map((a) => ({ id: a.user_id, name: a.name, status: a.status }))}
        quickReplies={quickReplies.map((q) => ({ id: q.id, shortcut: q.shortcut, title: q.title, body: q.body }))}
        optOut={optOut ? { source: optOut.source, created_at: optOut.created_at } : null}
        backHref={backHref}
        canToggleAi={canToggleAi}
        canViewAiRuns={can(ctx.role, "ai.runs.view")}
        aiAgents={aiAgents.map((a) => ({ id: a.id, name: a.name }))}
        aiCase={aiState.openCase}
        aiRuns={aiRuns}
      />
      <aside aria-label="Contato" className="bg-muted/30 hidden w-76 shrink-0 overflow-y-auto border-l p-3 text-sm xl:block">
        <div className="bg-card ring-border/70 flex flex-col items-center rounded-xl p-4 text-center shadow-sm ring-1">
        <Initials name={conversation.contact_name} className="mb-2 size-14 text-base" />
        <h2 className="text-base font-semibold">
          <Link href={`/crm/contatos/${conversation.contact_id}`} className="underline-offset-4 hover:underline">
            {conversation.contact_name}
          </Link>
        </h2>
        <dl className="text-muted-foreground mt-1 grid gap-0.5 text-xs">
          {conversation.contact_phone ? (
            <div>
              <dt className="sr-only">Telefone</dt>
              <dd>{formatPhone(conversation.contact_phone)}</dd>
            </div>
          ) : null}
          {conversation.contact_email ? (
            <div>
              <dt className="sr-only">E-mail</dt>
              <dd className="truncate">{conversation.contact_email}</dd>
            </div>
          ) : null}
          <div>
            <dt className="sr-only">Desde</dt>
            <dd>Conversa desde {formatDateTime(conversation.created_at, prefs.timezone)}</dd>
          </div>
        </dl>
        {conversation.contact_blocked_at ? <p className="text-destructive mt-2">Contato bloqueado.</p> : null}
        </div>

        <section className="bg-card ring-border/70 mt-3 grid gap-2 rounded-xl p-3 shadow-sm ring-1" aria-labelledby="panel-leads">
          <div className="flex items-center justify-between">
            <h3 id="panel-leads" className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
              Leads
            </h3>
            {pipelines.length && !conversation.contact_anonymized_at ? (
              <FormDialog
                action={createLeadAction}
                title="Novo lead para este contato"
                trigger={
                  <>
                    <PlusIcon /> Lead
                  </>
                }
                triggerVariant="ghost"
                triggerSize="sm"
                submitLabel="Criar"
              >
                <Field label="Título" name="title" defaultValue={conversation.contact_name} required />
                <SelectField
                  label="Funil"
                  name="pipeline_id"
                  defaultValue={(pipelines.find((p) => p.is_default) ?? pipelines[0])!.id}
                  options={pipelines.map((p) => ({ value: p.id, label: p.name }))}
                />
                <Field label="Valor (R$)" name="value" inputMode="decimal" placeholder="0,00" />
                <ContactPicker
                  initial={{ id: conversation.contact_id, name: conversation.contact_name, phone_e164: conversation.contact_phone }}
                />
              </FormDialog>
            ) : null}
          </div>
          {conversation.leads.length ? (
            <ul className="grid gap-2">
              {conversation.leads.map((l) => (
                <li key={l.id} className="hover:border-primary/30 rounded-lg border p-2 transition-colors">
                  <Link href={`/crm/leads/${l.id}`} className="font-medium underline-offset-4 hover:underline">
                    {l.title}
                  </Link>
                  <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-xs">
                    <LeadStatusBadge status={l.status} />
                    <span>
                      {l.pipeline_name} · {l.stage_name}
                    </span>
                    <span className="ml-auto tabular-nums">{money(l.value_cents, l.currency)}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">Nenhum lead.</p>
          )}
        </section>

        <section className="bg-card ring-border/70 mt-3 grid gap-2 rounded-xl p-3 shadow-sm ring-1" aria-labelledby="panel-tasks">
          <h3 id="panel-tasks" className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            Tarefas abertas
          </h3>
          {conversation.tasks.length ? (
            <ul className="grid gap-1">
              {conversation.tasks.map((t) => (
                <li key={t.id} className="flex justify-between gap-2">
                  <span className="truncate">{t.title}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">{t.due_at ? formatDateTime(t.due_at, prefs.timezone) : ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">Nenhuma tarefa aberta.</p>
          )}
          <Link href={`/crm/contatos/${conversation.contact_id}`} className="text-xs underline underline-offset-4">
            Ver contato completo
          </Link>
        </section>

        {aiState.lastTransfer ? (
          <section className="bg-card ring-border/70 mt-3 grid gap-1.5 rounded-xl p-3 shadow-sm ring-1" aria-labelledby="panel-transfer">
            <h3 id="panel-transfer" className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
              Passagem entre agentes
            </h3>
            <p>
              {aiState.lastTransfer.from_name ?? "Um agente"} → <span className="font-medium">{aiState.lastTransfer.to_name ?? "outro agente"}</span>
            </p>
            <p className="text-muted-foreground text-xs">
              {aiState.lastTransfer.reason} · {formatDateTime(aiState.lastTransfer.created_at, prefs.timezone)}
            </p>
            {aiState.lastTransfer.summary ? <p className="text-muted-foreground text-xs">{aiState.lastTransfer.summary}</p> : null}
          </section>
        ) : null}

        {followup ? (
          <ConversationFollowupPanel
            conversationId={conversation.id}
            data={followup}
            timezone={prefs.timezone}
            disabled={!!conversation.contact_blocked_at || !!conversation.contact_anonymized_at || !!optOut}
          />
        ) : null}
      </aside>
    </InboxLayout>
  );
}
