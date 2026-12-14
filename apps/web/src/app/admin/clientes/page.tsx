import { AlertTriangleIcon, Building2Icon, CalendarCheck2Icon, HeartPulseIcon, MessageCircleIcon, PlusIcon, SmartphoneIcon } from "lucide-react";
import { formatPercent, formatUsdMicros, rate } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, Field, FormDialog, SubmitButton } from "@/components/form";
import { Initials, StatCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requirePlatformAdmin } from "@/server/session";
import { listClinics } from "@/server/services/agency";
import { createClinicAction, joinClinicAction, setClinicHealthRulesAction } from "../actions";

export const metadata = { title: "Clínicas" };

const NUM = new Intl.NumberFormat("pt-BR");

export default async function AdminClinics() {
  const admin = await requirePlatformAdmin();
  const clinics = await listClinics(admin.id);
  const active = clinics.filter((c) => c.status === "active");
  const withAlerts = active.filter((c) => c.alerts.length).length;
  const bookings = active.reduce((s, c) => s + c.bookingsNext7, 0);
  const attended = active.reduce((s, c) => s + c.attendedMonth, 0);
  const noShows = active.reduce((s, c) => s + c.noShowsMonth, 0);

  return (
    <>
      <PageHeader
        icon="agentHub"
        eyebrow="Clientes"
        title="Clínicas"
        description="A carteira da agência: cada clínica com o número, os agentes, a agenda da semana e o que precisa de atenção. Só números; para mexer, entre na clínica."
        actions={
          <FormDialog
            action={createClinicAction}
            title="Nova clínica"
            description="Cria a empresa com você como admin e abre o hub de modelos para instalar o atendimento. Depois, convide o dono da clínica em Equipe."
            trigger={
              <>
                <PlusIcon /> Nova clínica
              </>
            }
            triggerSize="sm"
            submitLabel="Criar e abrir o hub"
          >
            <Field label="Nome da clínica" name="name" placeholder="Clínica Bella Pele" maxLength={80} />
          </FormDialog>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Clínicas ativas" value={NUM.format(active.length)} hint={`${NUM.format(clinics.length - active.length)} suspensas`} icon={Building2Icon} tone="primary" />
        <StatCard label="Precisam de atenção" value={NUM.format(withAlerts)} hint="Número caiu, chave, alertas ou falhas" icon={AlertTriangleIcon} tone={withAlerts ? "warning" : "neutral"} />
        <StatCard label="Consultas nos próximos 7 dias" value={NUM.format(bookings)} icon={CalendarCheck2Icon} tone="lime" />
        <StatCard label="Comparecimento no mês" value={formatPercent(rate(attended, attended + noShows))} hint={`${NUM.format(attended)} vieram · ${NUM.format(noShows)} faltaram`} icon={CalendarCheck2Icon} />
      </div>

      {clinics.length === 0 ? (
        <EmptyState title="Nenhuma clínica ainda" icon={Building2Icon}>
          Crie a primeira com “Nova clínica”.
        </EmptyState>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2" aria-label="Clínicas">
          {clinics.map((c) => (
            <li key={c.id} className="bg-card shadow-card ring-border/80 flex flex-col gap-3 rounded-2xl p-5 ring-1">
              <div className="flex items-start gap-3">
                <Initials name={c.name} className="size-10 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold">{c.name}</h2>
                  <p className="text-muted-foreground truncate text-xs">
                    {c.packageName ?? "Sem pacote"} · {NUM.format(c.members)} pessoa(s){c.isMember ? " · você é membro" : ""}
                  </p>
                </div>
                {c.status === "suspended" ? <Badge variant="secondary">Suspensa</Badge> : c.alerts.length ? <Badge variant="warning">Atenção</Badge> : <Badge variant="success">Em dia</Badge>}
              </div>

              {c.alerts.length ? (
                <ul className="grid gap-1" aria-label={`Alertas de ${c.name}`}>
                  {c.alerts.map((a) => (
                    <li key={a.kind} className="flex items-center gap-2 text-sm">
                      <AlertTriangleIcon className="size-4 shrink-0 text-amber-600" aria-hidden />
                      {a.label}
                    </li>
                  ))}
                </ul>
              ) : null}

              <dl className="grid grid-cols-2 gap-2 border-t pt-3 text-xs sm:grid-cols-4">
                <div>
                  <dt className="text-muted-foreground flex items-center gap-1">
                    <SmartphoneIcon className="size-3.5" aria-hidden /> WhatsApp
                  </dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">
                    {c.channelsWorking}/{c.channelsTotal}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground flex items-center gap-1">
                    <MessageCircleIcon className="size-3.5" aria-hidden /> Conversas 7d
                  </dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{NUM.format(c.conversationsWeek)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Comparecimento</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{formatPercent(rate(c.attendedMonth, c.attendedMonth + c.noShowsMonth))}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">IA no mês</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{formatUsdMicros(c.aiCostMonthMicros)}</dd>
                </div>
              </dl>
              <p className="text-muted-foreground text-xs">
                {NUM.format(c.agentsLive)} agente(s) no ar · {NUM.format(c.bookingsNext7)} consulta(s) nos próximos 7 dias
              </p>

              {c.status === "active" ? (
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  <ActionForm action={joinClinicAction} toastErrors>
                    <input type="hidden" name="org_id" value={c.id} />
                    <SubmitButton size="sm" pendingLabel="Entrando…">
                      {c.isMember ? "Abrir a clínica" : "Entrar como suporte"}
                    </SubmitButton>
                  </ActionForm>
                  <ActionForm action={joinClinicAction} toastErrors>
                    <input type="hidden" name="org_id" value={c.id} />
                    <input type="hidden" name="next" value="resultados" />
                    <Button type="submit" size="sm" variant="outline">
                      Resultados
                    </Button>
                  </ActionForm>
                  <ActionForm action={setClinicHealthRulesAction} toastErrors className="ml-auto">
                    <input type="hidden" name="org_id" value={c.id} />
                    <input type="hidden" name="on" value={c.healthRules ? "0" : "1"} />
                    <Button type="submit" size="sm" variant="ghost" title={c.healthRules ? "Desligar as regras de saúde" : "Ligar as regras de saúde"}>
                      <HeartPulseIcon className={c.healthRules ? "text-primary" : "text-muted-foreground"} aria-hidden />
                      {c.healthRules ? "Saúde: ligada" : "Saúde: desligada"}
                    </Button>
                  </ActionForm>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
