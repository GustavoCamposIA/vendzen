import Link from "next/link";
import { ArrowLeftIcon, VideoIcon } from "lucide-react";
import {
  BOOKING_LOCATION_LABELS,
  BOOKING_SOURCE_LABELS,
  BOOKING_STATUS_LABELS,
  bookingLocationLine,
  localDateKey,
  type BookingLocationKind,
  type BookingStatus,
} from "@vendzen/core";
import { bookingStatusVariant } from "@/components/agenda/ui";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit, Field, FormDialog, TextareaField } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { getBooking } from "@/server/services/agenda";
import { orgPrefs } from "@/server/services/crm-common";
import { bookingOutcomeAction, cancelBookingAction, confirmBookingAction, rescheduleBookingAction } from "../../actions";

export const metadata = { title: "Reunião" };

const GOOGLE_LABELS: Record<string, string> = {
  pendente: "Criando o evento no Google…",
  ok: "No Google Agenda de quem atende",
  sem_google: "Sem Google conectado: sem evento nem Meet",
  erro: "O Google falhou; a reunião segue sem o evento",
};

export default async function BookingPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("calendar.view");
  const { id } = await params;
  const [b, prefs] = await Promise.all([getBooking(ctx, id), orgPrefs(ctx)]);
  const tz = prefs.timezone;
  const open = b.status === "agendada";
  const startLocal = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(b.starts_at));
  const when = `${formatDateTime(b.starts_at, tz)} – ${new Intl.DateTimeFormat("pt-BR", { timeZone: tz, timeStyle: "short" }).format(new Date(b.ends_at))}`;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["booking"]} />
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/agenda">
            <ArrowLeftIcon /> Agenda
          </Link>
        </Button>
      </div>
      <PageHeader
        title={`${b.title} · ${b.contact_name ?? b.invitee_name}`}
        description={`${when} (${tz}) · com ${b.host_name || b.host_email}`}
        actions={
          open && b.canEdit ? (
            <>
              <FormDialog action={rescheduleBookingAction} title="Remarcar" trigger="Remarcar" triggerVariant="outline" triggerSize="sm" submitLabel="Remarcar">
                <input type="hidden" name="id" value={b.id} />
                <input type="hidden" name="timezone" value={tz} />
                <p className="text-muted-foreground text-sm">
                  A duração fica a mesma. A pessoa recebe o novo horário por e-mail. Horário no fuso {tz}.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Data" name="date" type="date" required defaultValue={localDateKey(new Date(b.starts_at), tz)} />
                  <Field label="Hora" name="time" type="time" required step={300} defaultValue={startLocal} />
                </div>
              </FormDialog>
              <FormDialog action={cancelBookingAction} title="Cancelar reunião" trigger="Cancelar" triggerVariant="outline" triggerSize="sm" submitLabel="Cancelar reunião">
                <input type="hidden" name="id" value={b.id} />
                <TextareaField label="Motivo" name="reason" required rows={3} maxLength={500} hint="Vai no e-mail de cancelamento para a pessoa." />
              </FormDialog>
            </>
          ) : null
        }
      />

      {b.google_status === "erro" && b.google_error ? (
        <Alert variant="destructive">
          <AlertDescription>O Google recusou o evento: {b.google_error}. Confira a conexão em Agenda → Google.</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              Reunião <Badge variant={bookingStatusVariant(b.status)}>{BOOKING_STATUS_LABELS[b.status as BookingStatus]}</Badge>
              {open && b.confirmed_at ? <Badge variant="success">Presença confirmada</Badge> : null}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p>
              <span className="text-muted-foreground">Onde: </span>
              {BOOKING_LOCATION_LABELS[b.location_kind as BookingLocationKind]}
              {b.location_kind !== "google_meet" ? ` — ${bookingLocationLine({ locationKind: b.location_kind as BookingLocationKind, locationValue: b.location_value, meetUrl: null })}` : null}
            </p>
            {b.meet_url ? (
              <p>
                <a href={b.meet_url} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 hover:underline">
                  <VideoIcon className="size-4" aria-hidden /> {b.meet_url}
                </a>
              </p>
            ) : null}
            <p>
              <span className="text-muted-foreground">Google: </span>
              {GOOGLE_LABELS[b.google_status] ?? b.google_status}
            </p>
            <p>
              <span className="text-muted-foreground">Marcada por: </span>
              {BOOKING_SOURCE_LABELS[b.source as keyof typeof BOOKING_SOURCE_LABELS] ?? b.source} em {formatDateTime(b.created_at, tz)}
              {b.reschedule_count > 0 ? ` · remarcada ${b.reschedule_count}×` : null}
            </p>
            {b.status === "cancelada" ? (
              <p>
                <span className="text-muted-foreground">Cancelada {b.cancelled_by === "convidado" ? "pela pessoa" : "pela equipe"}: </span>
                {b.cancel_reason || "sem motivo"}
              </p>
            ) : null}
            {open && !b.ended ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-muted-foreground">Presença: </span>
                {b.confirmed_at ? `confirmada em ${formatDateTime(b.confirmed_at, tz)}` : "ainda não confirmada"}
                {b.canEdit ? (
                  <ActionForm action={confirmBookingAction} toastErrors>
                    <input type="hidden" name="id" value={b.id} />
                    <input type="hidden" name="confirmed" value={b.confirmed_at ? "0" : "1"} />
                    <Button type="submit" size="sm" variant={b.confirmed_at ? "ghost" : "outline"}>
                      {b.confirmed_at ? "Desfazer confirmação" : "Confirmar presença"}
                    </Button>
                  </ActionForm>
                ) : null}
              </div>
            ) : null}
            {open && b.canEdit && b.ended ? (
              <div className="flex flex-wrap gap-2 pt-2">
                <ActionForm action={bookingOutcomeAction} toastErrors>
                  <input type="hidden" name="id" value={b.id} />
                  <input type="hidden" name="outcome" value="realizada" />
                  <Button type="submit" size="sm">
                    Realizada
                  </Button>
                </ActionForm>
                <ActionForm action={bookingOutcomeAction} toastErrors>
                  <input type="hidden" name="id" value={b.id} />
                  <input type="hidden" name="outcome" value="nao_compareceu" />
                  <ConfirmSubmit size="sm" variant="outline" message="Marcar que a pessoa não compareceu?">
                    Não compareceu
                  </ConfirmSubmit>
                </ActionForm>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Quem marcou</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p className="font-medium">{b.invitee_name}</p>
            {b.invitee_email ? <p>{b.invitee_email}</p> : null}
            {b.invitee_phone ? <p>WhatsApp: {b.invitee_phone}</p> : null}
            <p className="text-muted-foreground">Fuso da pessoa: {b.invitee_timezone}</p>
            {b.contact_id ? (
              <p>
                <Link href={`/crm/contatos/${b.contact_id}`} className="text-primary hover:underline">
                  Ver contato{b.contact_name ? `: ${b.contact_name}` : ""}
                </Link>
              </p>
            ) : null}
            {b.lead_id ? (
              <p>
                <Link href={`/crm/leads/${b.lead_id}`} className="text-primary hover:underline">
                  Ver lead{b.lead_title ? `: ${b.lead_title}` : ""}
                </Link>
              </p>
            ) : null}
            {b.answers.length ? (
              <dl className="mt-2 grid gap-2 border-t pt-3">
                {b.answers.map((a) => (
                  <div key={a.label}>
                    <dt className="text-muted-foreground text-xs">{a.label}</dt>
                    <dd className="whitespace-pre-wrap">{a.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
