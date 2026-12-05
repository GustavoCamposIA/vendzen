import { can, DEFAULT_WARMUP_STEPS, warmupStepsSchema } from "@vendzen/core";
import { AntiBanFields, describeWindow } from "@/components/channel-antiban";
import { PageHeader } from "@/components/app-shell/page-header";
import { ChannelFields, ChannelQr, ChannelStatusBadge } from "@/components/channels";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, FormDialog, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPhone } from "@vendzen/core";
import { requireOrg } from "@/server/session";
import {
  channelEntryOptions,
  channelUsage,
  getStopKeywords,
  listChannels,
  parseSendWindow,
  type ChannelRow,
} from "@/server/services/channels";
import { listSectors } from "@/server/services/sectors";
import {
  archiveChannelAction,
  connectChannelAction,
  createChannelAction,
  disconnectChannelAction,
  updateAntiBanAction,
  updateChannelAction,
  updateStopKeywordsAction,
} from "../actions";

function antiBanOf(ch: ChannelRow) {
  const steps = warmupStepsSchema.safeParse(ch.warmup_steps);
  return {
    id: ch.id,
    hourly_limit: ch.hourly_limit,
    daily_limit: ch.daily_limit,
    window: parseSendWindow(ch.send_window),
    warmup_enabled: ch.warmup_enabled,
    warmup_steps: steps.success ? steps.data : DEFAULT_WARMUP_STEPS,
    min_interval_ms: ch.min_interval_ms,
    jitter_ms: ch.jitter_ms,
  };
}

const limit = (used: number, max: number | null) => (max ? `${used} de ${max}` : `${used}`);

export const metadata = { title: "Conexões" };

export default async function ConnectionsPage() {
  const { ctx } = await requireOrg("channels.read");
  const manage = can(ctx.role, "channels.manage");
  const [channels, options, sectorRows, stopKeywords] = await Promise.all([
    listChannels(ctx),
    manage ? channelEntryOptions(ctx) : Promise.resolve([]),
    manage ? listSectors(ctx) : Promise.resolve([]),
    getStopKeywords(ctx),
  ]);
  const sectors = sectorRows.map((s) => ({ id: s.id, name: s.name }));
  const usage = new Map(await Promise.all(channels.map(async (ch) => [ch.id, await channelUsage(ctx, ch)] as const)));

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["channel"]} />
      <PageHeader
        title="Conexões"
        description="Números de WhatsApp da organização. Cada número é pareado uma vez pelo QR e recebe as conversas na inbox."
        actions={
          manage ? (
            <FormDialog action={createChannelAction} title="Nova conexão" trigger="Conectar número" submitLabel="Criar e mostrar QR">
              <ChannelFields options={options} sectors={sectors} />
            </FormDialog>
          ) : null
        }
      />

      {channels.length === 0 ? (
        <EmptyState title="Nenhum número conectado">
          {manage ? "Clique em “Conectar número” e leia o QR com o WhatsApp do celular." : "Peça a um administrador para conectar o WhatsApp."}
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {channels.map((ch) => (
            <Card key={ch.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>{ch.name}</CardTitle>
                  <ChannelStatusBadge status={ch.status} />
                </div>
                <CardDescription>
                  {ch.phone_e164 ? formatPhone(ch.phone_e164) : "Número ainda não pareado"}
                  {ch.profile_name ? ` · ${ch.profile_name}` : ""}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                {ch.status_detail ? (
                  <p role="status" className="text-destructive text-sm">
                    {ch.status_detail}
                  </p>
                ) : null}
                {manage ? <ChannelQr channelId={ch.id} status={ch.status} /> : null}
                {(() => {
                  const u = usage.get(ch.id)!;
                  const cfg = antiBanOf(ch);
                  return (
                    <dl className="text-muted-foreground grid grid-cols-2 gap-x-4 gap-y-1 text-sm" aria-label={`Envios de ${ch.name}`}>
                      <dt>Última hora</dt>
                      <dd className="text-foreground tabular-nums">{limit(u.last_hour, cfg.hourly_limit)}</dd>
                      <dt>Hoje</dt>
                      <dd className="text-foreground tabular-nums">{limit(u.today, cfg.daily_limit)}</dd>
                      <dt>Retidas agora</dt>
                      <dd className={u.held ? "font-medium text-amber-700 dark:text-amber-400" : "text-foreground"}>{u.held}</dd>
                      <dt>Horário de envio</dt>
                      <dd className="text-foreground">{describeWindow(cfg.window)}</dd>
                      <dt>Aquecimento</dt>
                      <dd className="text-foreground">
                        {u.warmup
                          ? `dia ${u.warmup.day} de ${u.warmup.totalDays} · até ${u.warmup.daily}/dia p/ contatos novos`
                          : cfg.warmup_enabled
                            ? "concluído"
                            : "desligado"}
                      </dd>
                    </dl>
                  );
                })()}
                {manage ? (
                  <div className="flex flex-wrap gap-2">
                    {ch.status !== "working" && ch.status !== "scan_qr_code" ? (
                      <ActionForm action={connectChannelAction} toastErrors>
                        <input type="hidden" name="id" value={ch.id} />
                        <SubmitButton size="sm" pendingLabel="Conectando…">
                          {ch.status === "stopped" ? "Conectar" : "Reconectar"}
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                    <FormDialog
                      action={updateAntiBanAction}
                      title={`Proteção do número — ${ch.name}`}
                      description="Evita bloqueio do WhatsApp: mensagens que passam do limite ficam retidas e saem sozinhas depois."
                      trigger="Proteção"
                      triggerVariant="outline"
                      triggerSize="sm"
                      wide
                    >
                      <AntiBanFields channel={antiBanOf(ch)} />
                    </FormDialog>
                    <FormDialog
                      action={updateChannelAction}
                      title={`Editar ${ch.name}`}
                      trigger="Editar"
                      triggerVariant="outline"
                      triggerSize="sm"
                    >
                      <input type="hidden" name="id" value={ch.id} />
                      <ChannelFields options={options} initial={ch} sectors={sectors} />
                    </FormDialog>
                    {ch.status === "working" || ch.status === "scan_qr_code" ? (
                      <ActionForm action={disconnectChannelAction} toastErrors>
                        <input type="hidden" name="id" value={ch.id} />
                        <ConfirmSubmit size="sm" variant="outline" message={`Desconectar ${ch.name}? O WhatsApp do celular sai deste dispositivo.`}>
                          Desconectar
                        </ConfirmSubmit>
                      </ActionForm>
                    ) : null}
                    <ActionForm action={archiveChannelAction} toastErrors>
                      <input type="hidden" name="id" value={ch.id} />
                      <ConfirmSubmit
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        message={`Remover a conexão ${ch.name}? As conversas continuam no histórico, mas não chegam mensagens novas.`}
                      >
                        Remover
                      </ConfirmSubmit>
                    </ActionForm>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Descadastro (STOP)</CardTitle>
          <CardDescription>
            Se o contato mandar só uma destas palavras, ele sai da lista e não recebe mais mensagens de nenhum número. Um gerente pode
            reverter na conversa, com o consentimento do contato.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {manage ? (
            <ActionForm action={updateStopKeywordsAction} toastErrors className="grid gap-2 sm:max-w-xl">
              <label htmlFor="f-stop-keywords" className="text-sm font-medium">
                Palavras (separadas por vírgula)
              </label>
              <textarea
                id="f-stop-keywords"
                name="keywords"
                rows={2}
                defaultValue={stopKeywords.join(", ")}
                className="border-input bg-card shadow-field focus-visible:border-ring focus-visible:ring-ring/50 rounded-lg border px-2.5 py-2 text-sm outline-none focus-visible:ring-3"
              />
              <div>
                <SubmitButton size="sm">Salvar palavras</SubmitButton>
              </div>
            </ActionForm>
          ) : (
            <p className="text-sm">{stopKeywords.join(", ")}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
