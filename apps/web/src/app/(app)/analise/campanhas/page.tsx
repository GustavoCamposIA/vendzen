import { CalendarCheck2Icon, MegaphoneIcon, PencilIcon, PlusIcon, UserPlusIcon, WalletIcon } from "lucide-react";
import { AD_CAMPAIGN_CHANNELS, campaignWhatsappText, formatMoney, formatPercent, type AdCampaignChannel } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, FormDialog } from "@/components/form";
import { StatCard, TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listCampaigns } from "@/server/services/campaigns";
import { createCampaignAction, setCampaignStatusAction, updateCampaignAction } from "./actions";
import { CampaignFields } from "./campaign-fields";
import { CopyText } from "@/components/copy-text";

export const metadata = { title: "Campanhas" };

const NUM = new Intl.NumberFormat("pt-BR");

export default async function CampaignsPage() {
  const { ctx } = await requireOrg("campaigns.manage");
  const { campaigns, whatsappPhone, unattributed } = await listCampaigns(ctx);
  const money = (cents: number | null, currency = "BRL") => (cents === null ? "—" : formatMoney({ amountCents: cents, currency }));
  const active = campaigns.filter((c) => c.status === "ativa");
  const total = campaigns.reduce(
    (s, c) => ({ spend: s.spend + c.numbers.spendCents, contacts: s.contacts + c.numbers.contacts, bookings: s.bookings + c.numbers.bookings, attended: s.attended + c.numbers.attended }),
    { spend: 0, contacts: 0, bookings: 0, attended: 0 },
  );
  const digits = whatsappPhone?.replace(/\D/g, "") ?? null;

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Campanhas"
        description="De onde vêm os pacientes e quanto custa cada consulta. O contato entra na campanha pelo código no texto do WhatsApp (#codigo) ou pelo utm_campaign do formulário."
        actions={
          <FormDialog
            action={createCampaignAction}
            title="Nova campanha"
            description="Use o código no texto pronto do anúncio de WhatsApp. O contato que mandar a mensagem com o código entra na campanha."
            trigger={
              <>
                <PlusIcon /> Nova campanha
              </>
            }
            triggerSize="sm"
            submitLabel="Criar campanha"
            wide
          >
            <CampaignFields />
          </FormDialog>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Investido" value={money(total.spend)} hint={`${NUM.format(active.length)} campanha(s) ativa(s)`} icon={WalletIcon} tone="primary" />
        <StatCard label="Contatos das campanhas" value={NUM.format(total.contacts)} hint={`${NUM.format(unattributed)} sem campanha nos últimos 30 dias`} icon={UserPlusIcon} />
        <StatCard label="Custo por agendamento" value={money(total.bookings && total.spend ? Math.round(total.spend / total.bookings) : null)} hint={`${NUM.format(total.bookings)} consultas`} icon={CalendarCheck2Icon} tone="lime" />
        <StatCard label="Custo por comparecimento" value={money(total.attended && total.spend ? Math.round(total.spend / total.attended) : null)} hint={`${NUM.format(total.attended)} vieram`} icon={CalendarCheck2Icon} />
      </div>

      {campaigns.length === 0 ? (
        <EmptyState title="Nenhuma campanha ainda" icon={MegaphoneIcon}>
          Crie a campanha com um código (ex.: botox-dez) e coloque “#botox-dez” no texto pronto do anúncio de WhatsApp.
        </EmptyState>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campanha</TableHead>
                <TableHead className="text-right">Investido</TableHead>
                <TableHead className="text-right">Contatos</TableHead>
                <TableHead className="text-right">Consultas</TableHead>
                <TableHead className="text-right">Vieram</TableHead>
                <TableHead className="text-right">Custo/consulta</TableHead>
                <TableHead className="text-right">Custo/comparec.</TableHead>
                <TableHead className="text-right">Vendas</TableHead>
                <TableHead>
                  <span className="sr-only">Ações</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((c) => {
                const text = campaignWhatsappText(c.code);
                const link = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null;
                return (
                  <TableRow key={c.id}>
                    <TableCell className="align-top">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{c.name}</span>
                        {c.status === "encerrada" ? <Badge variant="secondary">Encerrada</Badge> : <Badge variant="success">Ativa</Badge>}
                      </div>
                      <p className="text-muted-foreground text-xs">
                        {AD_CAMPAIGN_CHANNELS[c.channel as AdCampaignChannel] ?? c.channel} · <code className="font-mono">#{c.code}</code>
                        {c.utm_campaign ? <> · utm {c.utm_campaign}</> : null}
                      </p>
                      <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-1 text-xs">
                        <span className="truncate">Texto do anúncio: “{text}”</span>
                        <CopyText text={link ?? text} label={`Copiar ${link ? "link" : "texto"} do anúncio de ${c.name}`} />
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.spend_cents, c.currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{NUM.format(c.numbers.contacts)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {NUM.format(c.numbers.bookings)}
                      <span className="text-muted-foreground block text-xs">{formatPercent(c.metrics.bookingRate)} dos contatos</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {NUM.format(c.numbers.attended)}
                      <span className="text-muted-foreground block text-xs">{formatPercent(c.metrics.attendance)}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.metrics.costPerBooking, c.currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.metrics.costPerAttendance, c.currency)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(c.numbers.wonValueCents, c.currency)}
                      {c.metrics.roas !== null && c.numbers.wonValueCents ? (
                        <span className="text-muted-foreground block text-xs">{c.metrics.roas.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}× o investido</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="flex justify-end gap-1">
                        <FormDialog
                          action={updateCampaignAction}
                          title={`Editar “${c.name}”`}
                          trigger={
                            <>
                              <PencilIcon /> <span className="sr-only">Editar {c.name}</span>
                            </>
                          }
                          triggerVariant="ghost"
                          triggerSize="sm"
                          wide
                        >
                          <CampaignFields c={c} />
                        </FormDialog>
                        <ActionForm action={setCampaignStatusAction} toastErrors>
                          <input type="hidden" name="id" value={c.id} />
                          <input type="hidden" name="status" value={c.status === "ativa" ? "encerrada" : "ativa"} />
                          <Button type="submit" size="sm" variant="ghost">
                            {c.status === "ativa" ? "Encerrar" : "Reativar"}
                          </Button>
                        </ActionForm>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableCard>
      )}
      <p className="text-muted-foreground text-xs">
        Os números contam todos os contatos de cada campanha desde o começo (consultas de qualquer data). O contato fica com a primeira campanha que o trouxe.
      </p>
    </div>
  );
}
