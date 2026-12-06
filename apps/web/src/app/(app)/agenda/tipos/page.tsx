import Link from "next/link";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { BOOKING_LOCATION_KINDS, BOOKING_LOCATION_LABELS, can, questionsToLines, readQuestions, type BookingLocationKind } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { CopyButton } from "@/components/automations/shared";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, TextareaField } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { listBookingStageOptions, listEventTypes, publicBookingBase, type EventTypeRow } from "@/server/services/agenda";
import { listMemberOptions } from "@/server/services/crm-common";
import { createEventTypeAction, deleteEventTypeAction, eventTypeStatusAction, updateEventTypeAction } from "../actions";

export const metadata = { title: "Tipos de reunião" };

type Option = { value: string; label: string };

function EventTypeFields({ initial, owners, stages }: { initial?: EventTypeRow; owners: Option[] | null; stages: Option[] }) {
  return (
    <>
      {owners ? (
        <SelectField label="Quem atende" name="owner_user_id" defaultValue={initial?.owner_user_id ?? ""} placeholder="Eu" options={owners} />
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome" name="name" required maxLength={80} defaultValue={initial?.name} placeholder="Diagnóstico" />
        <Field
          label="Endereço na página"
          name="slug"
          required
          maxLength={48}
          defaultValue={initial?.slug}
          placeholder="diagnostico"
          hint="Letras minúsculas, números e hífen."
          autoCapitalize="none"
          spellCheck={false}
        />
      </div>
      <TextareaField label="Descrição" name="description" rows={2} maxLength={1000} defaultValue={initial?.description} hint="Aparece na página de agendamento." />
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium">Quem marca</legend>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" name="public_page" defaultChecked={initial?.public_page ?? true} className="size-4 accent-[var(--primary)]" />
          Página pública de agendamento
        </label>
        <p className="text-muted-foreground text-xs">
          Desmarcada, o cliente não agenda sozinho: só o agente de IA (que confirma dia e horário na conversa) e a equipe marcam. O link do
          e-mail continua servindo para cancelar.
        </p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Duração (min)" name="duration_minutes" type="number" min={5} max={480} required defaultValue={initial?.duration_minutes ?? 30} />
        <Field label="Horários a cada (min)" name="slot_step_minutes" type="number" min={5} max={240} defaultValue={initial?.slot_step_minutes ?? 30} />
        <Field label="Limite por dia" name="daily_limit" type="number" min={1} max={50} defaultValue={initial?.daily_limit ?? ""} hint="Vazio = sem limite." />
      </div>
      <div className="grid gap-4 sm:grid-cols-[14rem_1fr]">
        <SelectField
          label="Onde"
          name="location_kind"
          defaultValue={initial?.location_kind ?? "google_meet"}
          options={BOOKING_LOCATION_KINDS.map((k) => ({ value: k, label: BOOKING_LOCATION_LABELS[k] }))}
        />
        <Field
          label="Endereço, telefone ou link"
          name="location_value"
          maxLength={500}
          defaultValue={initial?.location_value}
          hint="Google Meet: deixe vazio (o link é criado sozinho). Telefone: vazio = vocês ligam."
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Intervalo antes (min)" name="buffer_before_minutes" type="number" min={0} max={240} defaultValue={initial?.buffer_before_minutes ?? 0} />
        <Field label="Intervalo depois (min)" name="buffer_after_minutes" type="number" min={0} max={240} defaultValue={initial?.buffer_after_minutes ?? 0} />
        <Field
          label="Antecedência (h)"
          name="min_notice_hours"
          type="number"
          min={0}
          max={720}
          step="0.5"
          defaultValue={initial ? initial.min_notice_minutes / 60 : 4}
        />
        <Field label="Até quantos dias à frente" name="max_days_ahead" type="number" min={1} max={365} defaultValue={initial?.max_days_ahead ?? 30} />
      </div>
      <TextareaField
        label="Perguntas do formulário"
        name="questions"
        rows={3}
        defaultValue={initial ? questionsToLines(readQuestions(initial.questions)) : ""}
        hint="Uma por linha; termine com * para ser obrigatória. Nome, e-mail e WhatsApp são sempre pedidos."
      />
      <SelectField
        label="Ao agendar, o lead vai para"
        name="stage"
        defaultValue={initial?.pipeline_id && initial.stage_id ? `${initial.pipeline_id}:${initial.stage_id}` : ""}
        placeholder="Não mexer no funil"
        options={stages}
      />
      <TextareaField
        label="Recado no e-mail de confirmação"
        name="email_note"
        rows={2}
        maxLength={1000}
        defaultValue={initial?.email_note}
        placeholder="Ex.: tenha em mãos os números do último mês."
      />
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">WhatsApp</legend>
        <p className="text-muted-foreground -mt-1 text-xs">
          Vai pelo número da conversa do contato, com a fila e o anti-ban de sempre. Quem pediu para não receber mensagens (STOP) não recebe.
        </p>
        {(
          [
            ["whatsapp_notices", "Avisar ao marcar, remarcar e cancelar", initial?.whatsapp_notices],
            ["remind_day_before", "Lembrete 1 dia antes", initial?.remind_day_before],
            ["remind_hour_before", "Lembrete 1 hora antes", initial?.remind_hour_before],
          ] as const
        ).map(([name, label, value]) => (
          <label key={name} className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" name={name} defaultChecked={value ?? true} className="size-4 accent-[var(--primary)]" />
            {label}
          </label>
        ))}
      </fieldset>
      {initial ? <input type="hidden" name="status" value={initial.status} /> : null}
    </>
  );
}

export default async function EventTypesPage() {
  const { ctx } = await requireOrg("calendar.own");
  const manager = can(ctx.role, "calendar.manage");
  const [types, stages, members, base] = await Promise.all([
    listEventTypes(ctx, { ownerId: manager ? null : ctx.userId }),
    listBookingStageOptions(ctx),
    manager ? listMemberOptions(ctx) : Promise.resolve(null),
    publicBookingBase(ctx),
  ]);
  const owners = members ? members.filter((m) => m.id !== ctx.userId).map((m) => ({ value: m.id, label: m.name })) : null;

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/agenda">
            <ArrowLeftIcon /> Agenda
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Tipos de reunião"
        description="Cada tipo ganha um link de agendamento, ou fica só para o agente de IA marcar na conversa. Os horários saem da sua semana (Agenda → Horários) e, com o Google conectado, o convite leva o Meet."
        actions={
          <FormDialog
            action={createEventTypeAction}
            title="Novo tipo de reunião"
            trigger={
              <>
                <PlusIcon /> Novo tipo
              </>
            }
            triggerSize="sm"
            submitLabel="Criar"
            wide
          >
            <EventTypeFields owners={owners} stages={stages} />
          </FormDialog>
        }
      />
      {types.length === 0 ? (
        <EmptyState title="Nenhum tipo de reunião">Crie o primeiro com “Novo tipo”, por exemplo “Diagnóstico, 40 minutos, Google Meet”.</EmptyState>
      ) : (
        <div className="grid gap-3">
          {types.map((t) => {
            const url = `${base}/${t.slug}`;
            return (
              <Card key={t.id}>
                <CardContent className="grid gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-medium">{t.name}</h2>
                    <Badge variant={t.status === "ativo" ? "default" : "secondary"}>{t.status === "ativo" ? "Ativo" : "Pausado"}</Badge>
                    {t.public_page ? null : <Badge variant="outline">Só pelo agente</Badge>}
                    <span className="text-muted-foreground text-sm">
                      {t.duration_minutes} min · {BOOKING_LOCATION_LABELS[t.location_kind as BookingLocationKind]}
                      {manager ? ` · ${t.owner_name || t.owner_email}` : ""}
                      {t.stage_name ? ` · lead vai para ${t.stage_name}` : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {t.public_page ? (
                      <>
                        <code className="bg-muted rounded px-2 py-1 text-xs break-all">{url}</code>
                        <CopyButton value={url} label="Copiar link" done="Link copiado." />
                        <Button asChild variant="outline" size="sm">
                          <a href={url} target="_blank" rel="noreferrer">
                            Abrir página
                          </a>
                        </Button>
                      </>
                    ) : (
                      <p className="text-muted-foreground text-sm">Sem página pública: o agente de IA marca na conversa.</p>
                    )}
                    <div className="ml-auto flex gap-1">
                      <FormDialog action={updateEventTypeAction} title={`Editar ${t.name}`} trigger="Editar" triggerVariant="outline" triggerSize="sm" wide>
                        <input type="hidden" name="id" value={t.id} />
                        <EventTypeFields initial={t} owners={owners} stages={stages} />
                      </FormDialog>
                      <ActionForm action={eventTypeStatusAction} toastErrors>
                        <input type="hidden" name="id" value={t.id} />
                        <input type="hidden" name="status" value={t.status === "ativo" ? "pausado" : "ativo"} />
                        <Button type="submit" size="sm" variant="ghost">
                          {t.status === "ativo" ? "Pausar" : "Ativar"}
                        </Button>
                      </ActionForm>
                      <ActionForm action={deleteEventTypeAction} toastErrors>
                        <input type="hidden" name="id" value={t.id} />
                        <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message={`Excluir o tipo “${t.name}”? Se já tiver reuniões, pause em vez de excluir.`}>
                          Excluir
                        </ConfirmSubmit>
                      </ActionForm>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
