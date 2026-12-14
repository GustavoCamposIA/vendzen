import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, BotIcon, PlusIcon, XIcon } from "lucide-react";
import { BOOKING_SOURCE_LABELS, BOOKING_STATUS_LABELS, LGPD_KINDS, LGPD_STATUSES, can, formatPhone, isAppError, uuidSchema } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, SubmitButton } from "@/components/form";
import { ContactPicker, ContactSearch } from "@/components/crm/pickers";
import { NewTaskForm, TaskList } from "@/components/crm/tasks";
import { CustomFieldInputs, CustomFieldValues, EmptyState, LeadStatusBadge, StageBadge, TagList, money } from "@/components/crm/ui";
import { formatChatTime, formatDateOnly, formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listContactBookings } from "@/server/services/agenda";
import { getContact } from "@/server/services/contacts";
import { listMemberOptions, orgPrefs } from "@/server/services/crm-common";
import { listPipelines } from "@/server/services/pipelines";
import { listTasks } from "@/server/services/tasks";
import { listContactConversations } from "@/server/services/conversations";
import { startConversationAction } from "../../../atendimento/actions";
import {
  addContactPhoneAction,
  addMemoryAction,
  deleteMemoryAction,
  createLeadAction,
  mergeContactsAction,
  removeContactPhoneAction,
  setContactBlockedAction,
  updateContactAction,
} from "../../actions";
import { setForceHumanAction } from "../../../ia/actions";
import { CpfReveal } from "./contact-client";
import { createLgpdRequestAction } from "../../../configuracoes/lgpd/actions";
import { LgpdRequestFields, STATUS_TONE } from "../../../configuracoes/lgpd/shared";
import { StatusDot } from "@/components/automations/shared";
import { listLgpdRequests } from "@/server/services/lgpd";
import { listMemories } from "@/server/services/memories";
import { listProposals } from "@/server/services/proposals";
import { ProposalsCard } from "@/components/crm/proposals-card";

export const metadata = { title: "Contato" };

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, user } = await requireOrg("contacts.read");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const data = await getContact(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const canLgpd = can(ctx.role, "lgpd.manage");
  const [members, prefs, tasks, pipelines, conversations, lgpdRequests, bookings, memories, proposals] = await Promise.all([
    listMemberOptions(ctx),
    orgPrefs(ctx),
    listTasks(ctx, { scope: "all", status: "all", contact_id: id, limit: 50 }),
    listPipelines(ctx),
    can(ctx.role, "inbox.read") ? listContactConversations(ctx, id) : Promise.resolve([]),
    canLgpd ? listLgpdRequests(ctx, { status: "todas", contact_id: id, limit: 20 }) : Promise.resolve([]),
    can(ctx.role, "calendar.view") ? listContactBookings(ctx, id) : Promise.resolve([]),
    listMemories(ctx, id),
    listProposals(ctx, { contactId: id }),
  ]);
  const { contact, phones, companies, leads, defs, hasCpf } = data;
  const canWrite = can(ctx.role, "contacts.write") && !contact.anonymized_at;
  const canAssign = can(ctx.role, "leads.assign");
  const isManager = can(ctx.role, "contacts.delete");
  const canToggleAi = can(ctx.role, "conversation.ai_toggle");
  const custom = (contact.custom_fields ?? {}) as Record<string, unknown>;

  if (contact.merged_into) {
    return (
      <EmptyState title="Este contato foi unido a outro">
        <Link className="underline" href={`/crm/contatos/${contact.merged_into}`}>
          Abrir o contato principal
        </Link>
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/crm/contatos">
            <ArrowLeftIcon /> Contatos
          </Link>
        </Button>
      </div>
      <PageHeader
        title={contact.name}
        avatarName={contact.name}
        description={`Origem: ${contact.source} · desde ${formatDateTime(contact.created_at, prefs.timezone)}`}
        actions={
          canWrite && pipelines.length ? (
            <FormDialog
              action={createLeadAction}
              title="Novo lead para este contato"
              trigger={
                <>
                  <PlusIcon /> Novo lead
                </>
              }
              triggerSize="sm"
              submitLabel="Criar"
            >
              <Field label="Título" name="title" required />
              <SelectField
                label="Funil"
                name="pipeline_id"
                defaultValue={(pipelines.find((p) => p.is_default) ?? pipelines[0])!.id}
                options={pipelines.map((p) => ({ value: p.id, label: p.name }))}
              />
              <Field label="Valor (R$)" name="value" inputMode="decimal" placeholder="0,00" />
              <ContactPicker initial={{ id: contact.id, name: contact.name, phone_e164: contact.phone_e164 }} />
            </FormDialog>
          ) : null
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {contact.blocked_at ? <Badge variant="destructive">Bloqueado{contact.blocked_reason ? `: ${contact.blocked_reason}` : ""}</Badge> : null}
        {contact.erased_at ? (
          <Badge variant="secondary">Dados apagados (LGPD)</Badge>
        ) : contact.anonymized_at ? (
          <Badge variant="secondary">Anonimizado (LGPD)</Badge>
        ) : null}
        {contact.force_human ? <Badge variant="outline">Sempre atendimento humano</Badge> : null}
        <TagList tags={contact.tags} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Conversas</CardTitle>
              <CardDescription>WhatsApp com este contato.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {conversations.length ? (
                <ul className="divide-y">
                  {conversations.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <Link href={`/atendimento/${c.id}`} className="font-medium underline-offset-4 hover:underline">
                        {c.channel_name}
                      </Link>
                      <span className="text-muted-foreground min-w-0 flex-1 truncate">{c.last_message_preview ?? "Sem mensagens"}</span>
                      {c.unread_count > 0 ? <Badge>{c.unread_count} não lidas</Badge> : null}
                      <span className="text-muted-foreground text-xs">{formatChatTime(c.last_message_at, prefs.timezone)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhuma conversa ainda.</p>
              )}
              {can(ctx.role, "inbox.reply") && !contact.anonymized_at && contact.phone_e164 && conversations.length === 0 ? (
                <ActionForm action={startConversationAction} toastErrors>
                  <input type="hidden" name="contact_id" value={contact.id} />
                  <SubmitButton size="sm" variant="outline" pendingLabel="Abrindo…">
                    Iniciar conversa
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Leads</CardTitle>
            </CardHeader>
            <CardContent>
              {leads.length ? (
                <ul className="divide-y">
                  {leads.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <Link href={`/crm/leads/${l.id}`} className="font-medium underline-offset-4 hover:underline">
                        {l.title}
                      </Link>
                      <StageBadge name={l.stage_name} color={l.color} />
                      <LeadStatusBadge status={l.status} />
                      <span className="text-muted-foreground">{l.pipeline_name}</span>
                      <span className="ml-auto tabular-nums">{money(l.value_cents, l.currency)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhum lead.</p>
              )}
            </CardContent>
          </Card>

          {bookings.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Reuniões</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {bookings.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <Link href={`/agenda/reuniao/${b.id}`} className="font-medium underline-offset-4 hover:underline">
                        {b.title}
                      </Link>
                      <Badge variant={b.status === "agendada" ? "default" : "secondary"}>{BOOKING_STATUS_LABELS[b.status as keyof typeof BOOKING_STATUS_LABELS] ?? b.status}</Badge>
                      <span className="text-muted-foreground">
                        {b.host_name ? `com ${b.host_name} · ` : ""}
                        {BOOKING_SOURCE_LABELS[b.source as keyof typeof BOOKING_SOURCE_LABELS] ?? b.source}
                      </span>
                      <span className="ml-auto tabular-nums">{formatDateTime(b.starts_at, prefs.timezone)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Memória</CardTitle>
              <CardDescription>O que os agentes de IA sabem deste contato e usam nas próximas conversas.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {memories.length ? (
                <ul className="grid gap-2" aria-label="Lembranças do contato">
                  {memories.map((m) => (
                    <li key={m.id} className="flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                      <div className="grid gap-1">
                        <span>{m.fact}</span>
                        <span className="text-muted-foreground flex items-center gap-1 text-xs">
                          {m.source === "ai_agent" ? (
                            <>
                              <BotIcon className="size-3" aria-hidden /> {m.agent_name ?? "Agente de IA"}
                            </>
                          ) : (
                            (m.author_name ?? "Equipe")
                          )}{" "}
                          · {formatDateTime(m.created_at, prefs.timezone)}
                        </span>
                      </div>
                      {canWrite && (isManager || m.created_by === user.id) ? (
                        <ActionForm action={deleteMemoryAction} toastErrors>
                          <input type="hidden" name="id" value={contact.id} />
                          <input type="hidden" name="memory_id" value={m.id} />
                          <ConfirmSubmit variant="ghost" size="icon" className="size-7" message="Apagar esta lembrança?" aria-label={`Apagar: ${m.fact}`}>
                            <XIcon className="size-3.5" />
                          </ConfirmSubmit>
                        </ActionForm>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nada guardado ainda. O agente guarda sozinho quando tem a ferramenta “Lembrar do contato”.</p>
              )}
              {canWrite ? (
                <ActionForm action={addMemoryAction} resetOnSuccess toastErrors className="flex gap-2">
                  <input type="hidden" name="id" value={contact.id} />
                  <div className="flex-1">
                    <Field label="Nova lembrança" name="fact" maxLength={300} placeholder="Ex.: prefere ser chamada de manhã" />
                  </div>
                  <SubmitButton size="sm" className="self-end">
                    Guardar
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <ProposalsCard proposals={proposals} contactId={contact.id} canCreate={can(ctx.role, "proposals.write") && !contact.anonymized_at} />

          <Card>
            <CardHeader>
              <CardTitle>Tarefas</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <TaskList tasks={tasks} timezone={prefs.timezone} canWrite={can(ctx.role, "tasks.write")} showLinks />
              {can(ctx.role, "tasks.write") && !contact.anonymized_at ? (
                <details>
                  <summary className="cursor-pointer text-sm font-medium">Nova tarefa</summary>
                  <div className="mt-3">
                    <NewTaskForm contactId={contact.id} members={members} canAssign={canAssign} currentUserId={user.id} />
                  </div>
                </details>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Dados</CardTitle>
            </CardHeader>
            <CardContent>
              {canWrite ? (
                <ActionForm action={updateContactAction} className="grid gap-4">
                  <input type="hidden" name="id" value={contact.id} />
                  <Field label="Nome" name="name" defaultValue={contact.name} required />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Telefone principal" name="phone" inputMode="tel" defaultValue={contact.phone_e164 ? formatPhone(contact.phone_e164) : ""} />
                    <Field label="E-mail" name="email" type="email" defaultValue={contact.email ?? ""} />
                    <Field label="Nascimento" name="birth_date" type="date" defaultValue={contact.birth_date ?? ""} />
                    <Field
                      label={hasCpf ? "Trocar CPF" : "CPF"}
                      name="cpf"
                      inputMode="numeric"
                      placeholder={hasCpf ? "Deixe em branco para manter" : ""}
                      hint="Guardado cifrado."
                    />
                    {canAssign ? (
                      <SelectField
                        label="Responsável"
                        name="owner_user_id"
                        defaultValue={contact.owner_user_id ?? ""}
                        placeholder="Sem responsável"
                        options={members.map((m) => ({ value: m.id, label: m.name }))}
                      />
                    ) : null}
                    <Field label="Etiquetas" name="tags" defaultValue={contact.tags.join(", ")} hint="Separe por vírgula." />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="force_human" defaultChecked={contact.force_human} className="size-4" />
                    Sempre atendimento humano (a IA não responde este contato)
                  </label>
                  {hasCpf ? (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="remove_cpf" className="size-4" /> Remover o CPF
                    </label>
                  ) : null}
                  <CustomFieldInputs defs={defs} values={custom} />
                  <div>
                    <SubmitButton size="sm">Salvar</SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <div className="grid gap-2">
                  <dl className="grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground text-xs">Telefone</dt>
                      <dd>{contact.phone_e164 ? formatPhone(contact.phone_e164) : "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-xs">E-mail</dt>
                      <dd>{contact.email ?? "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-xs">Nascimento</dt>
                      <dd>{formatDateOnly(contact.birth_date) || "—"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-xs">Responsável</dt>
                      <dd>{contact.owner_name ?? "—"}</dd>
                    </div>
                  </dl>
                  {/* Fora do <dl> de cima: um <dl> dentro de outro é inválido (axe). */}
                  <CustomFieldValues defs={defs} values={custom} />
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>CPF</CardTitle>
              <CardDescription>Dado sensível: cada visualização fica registrada na auditoria.</CardDescription>
            </CardHeader>
            <CardContent className="text-sm">
              {hasCpf ? <CpfReveal contactId={contact.id} canReveal={can(ctx.role, "contacts.pii")} /> : <span className="text-muted-foreground">Não informado.</span>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Outros telefones</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {phones.length ? (
                <ul className="grid gap-1 text-sm">
                  {phones.map((p) => (
                    <li key={p.id} className="flex items-center justify-between">
                      <span>
                        {formatPhone(p.phone_e164)}
                        {p.label ? <span className="text-muted-foreground"> · {p.label}</span> : null}
                      </span>
                      {canWrite ? (
                        <form action={removeContactPhoneAction}>
                          <input type="hidden" name="id" value={contact.id} />
                          <input type="hidden" name="phone_id" value={p.id} />
                          <Button type="submit" variant="ghost" size="icon" className="size-7" aria-label={`Remover ${formatPhone(p.phone_e164)}`}>
                            <XIcon className="size-3.5" />
                          </Button>
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhum.</p>
              )}
              {canWrite ? (
                <ActionForm action={addContactPhoneAction} resetOnSuccess className="grid gap-2">
                  <input type="hidden" name="id" value={contact.id} />
                  <div className="grid grid-cols-[1fr_110px] gap-2">
                    <Field label="Telefone" name="phone" inputMode="tel" />
                    <Field label="Rótulo" name="label" placeholder="Trabalho" />
                  </div>
                  <div>
                    <SubmitButton size="sm" variant="outline">
                      Adicionar
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Empresas</CardTitle>
            </CardHeader>
            <CardContent>
              {companies.length ? (
                <ul className="grid gap-1 text-sm">
                  {companies.map((c) => (
                    <li key={c.link_id}>
                      <Link href={`/crm/empresas/${c.id}`} className="underline-offset-4 hover:underline">
                        {c.name}
                      </Link>
                      {c.role_title ? <span className="text-muted-foreground"> · {c.role_title}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhuma. Vincule pela página da empresa.</p>
              )}
            </CardContent>
          </Card>

          {(canWrite || isManager || canToggleAi) && !contact.anonymized_at ? (
            <Card>
              <CardHeader>
                <CardTitle>Ações</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4">
                {canWrite ? (
                  <ActionForm action={setContactBlockedAction} className="grid gap-2" toastErrors>
                    <input type="hidden" name="id" value={contact.id} />
                    <input type="hidden" name="blocked" value={contact.blocked_at ? "false" : "true"} />
                    {!contact.blocked_at ? <Field label="Motivo do bloqueio (opcional)" name="reason" /> : null}
                    <div>
                      <SubmitButton size="sm" variant="outline">
                        {contact.blocked_at ? "Desbloquear" : "Bloquear contato"}
                      </SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
                {canToggleAi ? (
                  <ActionForm action={setForceHumanAction} className="grid gap-2" toastErrors>
                    <input type="hidden" name="contact_id" value={contact.id} />
                    <input type="hidden" name="value" value={contact.force_human ? "false" : "true"} />
                    <p className="text-muted-foreground text-xs">
                      {contact.force_human
                        ? "A IA nunca responde este contato: as conversas dele vão direto para a equipe."
                        : "Marque se este contato deve ser atendido só por pessoas (a IA sai das conversas dele agora)."}
                    </p>
                    <div>
                      <SubmitButton size="sm" variant="outline">
                        {contact.force_human ? "Deixar a IA atender de novo" : "IA nunca responde"}
                      </SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
                {isManager && !contact.anonymized_at ? (
                  <>
                    <ActionForm action={mergeContactsAction} className="grid gap-2" toastErrors resetOnSuccess>
                      <input type="hidden" name="id" value={contact.id} />
                      <ContactSearch name="merge_id" label="Juntar com duplicado" />
                      <p className="text-muted-foreground text-xs">
                        Leads, tarefas e telefones do duplicado passam para este contato; o duplicado deixa de aparecer.
                      </p>
                      <div>
                        <ConfirmSubmit size="sm" variant="outline" message="Juntar os dois contatos? Não dá para desfazer.">
                          Juntar
                        </ConfirmSubmit>
                      </div>
                    </ActionForm>
                    {canLgpd ? (
                      <ActionForm action={createLgpdRequestAction} className="grid gap-2 border-t pt-4" toastErrors>
                        <input type="hidden" name="contact_id" value={contact.id} />
                        <p className="text-sm font-medium">Solicitação LGPD do titular</p>
                        <p className="text-muted-foreground text-xs">
                          Cópia, correção ou apagamento dos dados. Fica registrada com prazo de 15 dias e só roda depois de aprovada.
                        </p>
                        <LgpdRequestFields defaultKind="apagar" />
                        <div>
                          <SubmitButton size="sm" variant="outline">
                            Registrar solicitação
                          </SubmitButton>
                        </div>
                      </ActionForm>
                    ) : null}
                  </>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {lgpdRequests.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>Solicitações LGPD</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-2 text-sm">
                  {lgpdRequests.map((r) => (
                    <li key={r.id}>
                      <Link className="flex items-center justify-between gap-2 hover:underline" href={`/configuracoes/lgpd/${r.id}`}>
                        <span>{LGPD_KINDS[r.kind]}</span>
                        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                          <StatusDot tone={STATUS_TONE[r.status]} />
                          {LGPD_STATUSES[r.status]} · {formatDateTime(r.created_at, prefs.timezone)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
