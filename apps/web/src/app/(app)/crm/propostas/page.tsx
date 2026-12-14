import Link from "next/link";
import { CheckCircle2Icon, FileTextIcon, SendIcon, WalletIcon } from "lucide-react";
import { PROPOSAL_STATUS_BADGE, PROPOSAL_STATUS_LABELS, formatMoney } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { RealtimeRefresh } from "@/components/realtime";
import { SegmentedLinks, StatCard, TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listProposals } from "@/server/services/proposals";

export const metadata = { title: "Propostas" };

const NUM = new Intl.NumberFormat("pt-BR");
const FILTERS = [
  { key: "", label: "Todas" },
  { key: "rascunho", label: "Rascunhos" },
  { key: "enviada", label: "Enviadas" },
  { key: "aceita", label: "Aceitas" },
  { key: "recusada", label: "Recusadas" },
] as const;

export default async function ProposalsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { ctx } = await requireOrg("leads.read");
  const { status = "" } = await searchParams;
  const all = await listProposals(ctx);
  const items = status ? all.filter((p) => p.shown_status === status) : all;
  const sum = (list: typeof all) => list.reduce((s, p) => s + p.total_cents, 0);
  const open = all.filter((p) => p.shown_status === "enviada");
  const accepted = all.filter((p) => p.shown_status === "aceita");
  const decided = all.filter((p) => p.shown_status === "aceita" || p.shown_status === "recusada");
  const money = (cents: number) => formatMoney({ amountCents: cents, currency: "BRL" });

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["notification"]} />
      <PageHeader
        title="Propostas"
        description="Propostas em PDF enviadas pelo WhatsApp. O cliente abre pelo link, vê os itens e aceita ou recusa; quem criou recebe um aviso."
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Em aberto" value={money(sum(open))} hint={`${NUM.format(open.length)} proposta(s) esperando resposta`} icon={SendIcon} tone="primary" />
        <StatCard label="Aceitas" value={money(sum(accepted))} hint={`${NUM.format(accepted.length)} proposta(s)`} icon={CheckCircle2Icon} tone="lime" />
        <StatCard
          label="Taxa de aceite"
          value={decided.length ? `${Math.round((accepted.length / decided.length) * 100)}%` : "—"}
          hint="das que o cliente já respondeu"
          icon={WalletIcon}
        />
      </div>

      <SegmentedLinks
        label="Filtrar por situação"
        className="w-fit"
        items={FILTERS.map((f) => ({ href: f.key ? `/crm/propostas?status=${f.key}` : "/crm/propostas", label: f.label, active: status === f.key }))}
      />

      {items.length === 0 ? (
        <EmptyState title={all.length ? "Nenhuma proposta nesta situação" : "Nenhuma proposta ainda"} icon={FileTextIcon}>
          Crie uma proposta pela ficha do contato ou do lead (botão “Nova proposta”).
        </EmptyState>
      ) : (
        <TableCard>
          <Table aria-label="Propostas">
            <TableHeader>
              <TableRow>
                <TableHead>Proposta</TableHead>
                <TableHead>Contato</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link href={`/crm/propostas/${p.id}`} className="font-medium hover:underline">
                      #{p.number} · {p.title}
                    </Link>
                    <span className="text-muted-foreground block text-xs">
                      {p.author_name ? `por ${p.author_name} · ` : ""}
                      {new Date(p.created_at).toLocaleDateString("pt-BR")}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Link href={`/crm/contatos/${p.contact_id}`} className="hover:underline">
                      {p.contact_name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant={PROPOSAL_STATUS_BADGE[p.shown_status]}>{PROPOSAL_STATUS_LABELS[p.shown_status]}</Badge>
                    {p.shown_status === "enviada" ? (
                      <span className="text-muted-foreground block text-xs">{p.viewed_at ? "O cliente abriu" : "Ainda não aberta"}</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney({ amountCents: p.total_cents, currency: p.currency })}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </div>
  );
}
