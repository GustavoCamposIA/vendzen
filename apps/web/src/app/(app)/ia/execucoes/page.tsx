import Link from "next/link";
import { AI_RUN_STATUS_LABELS, formatUsdMicros } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { RUN_VARIANT } from "@/components/ai/run-status";
import { EmptyState } from "@/components/crm/ui";
import { SELECT_CLASS } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { FILTER_BAR_CLASS } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listAgents, listRuns } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";

export const metadata = { title: "Execuções da IA" };

type Search = { agent_id?: string; status?: string; is_test?: string; cursor?: string };


export default async function RunsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ctx } = await requireOrg("ai.runs.view");
  const sp = await searchParams;
  const filters = {
    agent_id: sp.agent_id || undefined,
    status: sp.status || undefined,
    is_test: sp.is_test || undefined,
    cursor: sp.cursor || undefined,
    limit: 50,
  };
  const [{ items, nextCursor }, agents, prefs] = await Promise.all([listRuns(ctx, filters), listAgents(ctx), orgPrefs(ctx)]);
  const next = nextCursor ? `?${new URLSearchParams({ ...(sp.agent_id ? { agent_id: sp.agent_id } : {}), ...(sp.status ? { status: sp.status } : {}), ...(sp.is_test ? { is_test: sp.is_test } : {}), cursor: nextCursor })}` : null;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["ai_run"]} />
      <PageHeader
        title="Execuções da IA"
        description="Cada vez que o agente pensa numa conversa vira uma execução: o que ele viu, as ferramentas que usou, os guardrails e quanto custou. Os passos ficam guardados por 90 dias."
      />
      <form className={FILTER_BAR_CLASS} method="get">
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Agente</span>
          <select name="agent_id" defaultValue={sp.agent_id ?? ""} className={SELECT_CLASS}>
            <option value="">Todos</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Resultado</span>
          <select name="status" defaultValue={sp.status ?? ""} className={SELECT_CLASS}>
            <option value="">Todos</option>
            {Object.entries(AI_RUN_STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Origem</span>
          <select name="is_test" defaultValue={sp.is_test ?? ""} className={SELECT_CLASS}>
            <option value="">Conversas e testes</option>
            <option value="false">Só conversas</option>
            <option value="true">Só testes</option>
          </select>
        </label>
        <Button type="submit" size="sm" variant="outline">
          Filtrar
        </Button>
      </form>

      {items.length === 0 ? (
        <EmptyState title="Nenhuma execução">Quando o agente responder uma conversa (ou você testar), ela aparece aqui.</EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Agente</TableHead>
                  <TableHead>Contato</TableHead>
                  <TableHead>Resultado</TableHead>
                  <TableHead className="text-right">Custo</TableHead>
                  <TableHead className="text-right">Tempo</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm whitespace-nowrap">
                      <Link href={`/ia/execucoes/${r.id}`} className="hover:underline">
                        {formatDateTime(r.started_at, prefs.timezone)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.agent_name}
                      {r.version ? <span className="text-muted-foreground"> v{r.version}</span> : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.is_test ? <Badge variant="outline">Teste</Badge> : (r.contact_name ?? "—")}
                      {r.kind === "follow_up" ? (
                        <Badge variant="secondary" className="ml-1">
                          Follow-up
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-xs">
                      <Badge variant={RUN_VARIANT[r.status] ?? "outline"}>{AI_RUN_STATUS_LABELS[r.status]}</Badge>
                      {r.reason ? <span className="text-muted-foreground line-clamp-1 block text-xs">{r.reason}</span> : null}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">{formatUsdMicros(r.cost_usd_micros)}</TableCell>
                    <TableCell className="text-right text-sm tabular-nums">{r.latency_ms != null ? `${(r.latency_ms / 1000).toFixed(1)} s` : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {next ? (
              <div className="mt-4 flex justify-end">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/ia/execucoes${next}`}>Mais antigas</Link>
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
