import { can } from "@leadify/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { ChannelFields, ChannelQr, ChannelStatusBadge } from "@/components/channels";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, FormDialog, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPhone } from "@leadify/core";
import { requireOrg } from "@/server/session";
import { channelEntryOptions, listChannels } from "@/server/services/channels";
import {
  archiveChannelAction,
  connectChannelAction,
  createChannelAction,
  disconnectChannelAction,
  updateChannelAction,
} from "../actions";

export const metadata = { title: "Conexões" };

export default async function ConnectionsPage() {
  const { ctx } = await requireOrg("channels.read");
  const manage = can(ctx.role, "channels.manage");
  const [channels, options] = await Promise.all([listChannels(ctx), manage ? channelEntryOptions(ctx) : Promise.resolve([])]);

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["channel"]} />
      <PageHeader
        title="Conexões"
        description="Números de WhatsApp da organização. Cada número é pareado uma vez pelo QR e recebe as conversas na inbox."
        actions={
          manage ? (
            <FormDialog action={createChannelAction} title="Nova conexão" trigger="Conectar número" submitLabel="Criar e mostrar QR">
              <ChannelFields options={options} />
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
                      action={updateChannelAction}
                      title={`Editar ${ch.name}`}
                      trigger="Editar"
                      triggerVariant="outline"
                      triggerSize="sm"
                    >
                      <input type="hidden" name="id" value={ch.id} />
                      <ChannelFields options={options} initial={ch} />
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
    </div>
  );
}
