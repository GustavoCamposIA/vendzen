import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { LGPD_CHANNELS, LGPD_KINDS, LGPD_STATUSES, lgpdDaysLeft } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { StatusDot } from "@/components/automations/shared";
import { ContactSearch } from "@/components/crm/pickers";
import { EmptyState } from "@/components/crm/ui";
import { FormDialog } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { listLgpdRequests } from "@/server/services/lgpd";
import { cn } from "cn";
import { createLgpdRequestAction } from "./actions";
import { LgpdRequestFields, STATUS_TONE } from "./shared";

export const metadata = { title: "LGPD — solicitações do titular" };

export default async function LgpdPage({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const { ctx } = await requireOrg("lgpd.manage");
  const { ver } = await searchParams;
  const all = ver === "todas";
  const [requests, prefs] = await Promise.all([listLgpdRequests(ctx, { status: all ? "todas" : "abertas" }), orgPrefs(ctx)]);

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["lgpd"]} />
      <PageHeader
        title="LGPD — solicitações do titular"
        description="Pedidos de cópia, correção ou apagamento dos dados de um contato. A lei dá 15 dias para responder."
        actions={
          <FormDialog
            action={createLgpdRequestAction}
            title="Registrar solicitação"
            description="Nada acontece antes de um gerente aprovar. Apagar é definitivo e não tem volta."
            trigger={
              <>
                <PlusIcon aria-hidden /> Nova solicitação
              </>
            }
            submitLabel="Registrar"
          >
            <ContactSearch label="Contato (titular)" />
            <LgpdRequestFields />
          </FormDialog>
        }
      />

      <nav aria-label="Quais solicitações" className="bg-muted flex w-fit gap-0.5 rounded-lg p-0.5">
        <Button asChild size="sm" variant={all ? "tab" : "tabActive"}>
          <Link href="/configuracoes/lgpd" aria-current={all ? undefined : "page"}>
            Em andamento
          </Link>
        </Button>
        <Button asChild size="sm" variant={all ? "tabActive" : "tab"}>
          <Link href="/configuracoes/lgpd?ver=todas" aria-current={all ? "page" : undefined}>
            Todas
          </Link>
        </Button>
      </nav>

      {requests.length === 0 ? (
        <EmptyState title={all ? "Nenhuma solicitação registrada" : "Nenhuma solicitação em andamento"}>
          Quando um cliente pedir os dados dele (ou que sejam apagados), registre aqui ou pela página do contato.
        </EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Titular</TableHead>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead>Prazo</TableHead>
                  <TableHead>Registrada</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((r) => {
                  const done = r.status === "concluida" || r.status === "recusada";
                  const days = lgpdDaysLeft(r.due_at);
                  return (
                    <TableRow key={r.id} className="align-top">
                      <TableCell className="max-w-56">
                        <Link href={`/configuracoes/lgpd/${r.id}`} className="block truncate font-medium underline-offset-4 hover:underline">
                          {r.contact_name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-sm">
                        {LGPD_KINDS[r.kind]}
                        <span className="text-muted-foreground block text-xs">por {LGPD_CHANNELS[r.channel]}</span>
                      </TableCell>
                      <TableCell className="text-sm">
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot tone={STATUS_TONE[r.status]} /> {LGPD_STATUSES[r.status]}
                        </span>
                      </TableCell>
                      <TableCell className={cn("text-sm whitespace-nowrap", !done && days < 0 && "text-destructive font-medium")}>
                        {done ? "—" : days < 0 ? `Atrasada ${-days} dia(s)` : days === 0 ? "Vence hoje" : `${days} dia(s)`}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                        {formatDateTime(r.created_at, prefs.timezone)}
                        {r.requested_by_name ? <span className="block text-xs">{r.requested_by_name}</span> : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
