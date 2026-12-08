import { AlertTriangleIcon, InfoIcon } from "lucide-react";
import { UPDATE_REQUEST_STATUS_LABELS, shortSha, type UpdateRequestStatus } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requirePlatformAdmin } from "@/server/session";
import { getUpdateOverview } from "@/server/services/updates";
import { UpdateButtons } from "./update-buttons";
import { UpdateProgress } from "./update-progress";

export const metadata = { title: "Atualizações" };

/** A área da plataforma não tem fuso de empresa: horário de Brasília. */
const TZ = "America/Sao_Paulo";
const when = (d: Date | string | null) => (d ? formatDateTime(d, TZ) : "—");

const STATUS_VARIANT: Record<UpdateRequestStatus, "default" | "secondary" | "destructive" | "outline"> = {
  pendente: "outline",
  rodando: "secondary",
  ok: "default",
  voltou: "destructive",
  falhou: "destructive",
  expirado: "outline",
};

export default async function AdminUpdates() {
  await requirePlatformAdmin();
  const { state, status, open, history, lastLog } = await getUpdateOverview();
  const blockedReason = status.updateBlocked && status.updateBlocked !== "Já está na versão mais nova." ? status.updateBlocked : null;

  return (
    <>
      <PageHeader
        icon="updates"
        eyebrow="Sistema"
        title="Atualizações"
        description="A versão do Vendzen nesta VPS. O vigia confere sozinho todo dia às 4h (depois do backup); atualizar é só quando você clicar."
      />

      {status.vigia === "nunca" ? (
        <Alert>
          <InfoIcon aria-hidden />
          <AlertTitle>O vigia das atualizações ainda não está instalado</AlertTitle>
          <AlertDescription>
            <p>
              É ele que faz a atualização na VPS quando você clica aqui. Para instalar, rode uma vez no terminal da VPS (ou peça ao Claude
              Code de lá):
            </p>
            <code className="bg-muted mt-1 block rounded px-2 py-1 font-mono text-xs">sudo bash /opt/vendzen/app/infra/vigia.sh --install</code>
          </AlertDescription>
        </Alert>
      ) : status.vigia === "sem_sinal" && open?.status !== "rodando" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>Sem sinal do vigia há {status.vigiaSilentMinutes} min</AlertTitle>
          <AlertDescription>
            Ele roda a cada minuto pelo cron da VPS. Confira no terminal: <code className="font-mono text-xs">sudo bash /opt/vendzen/app/infra/vigia.sh --status</code>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Versão desta instalação
            {status.hasUpdate ? <Badge>Versão nova disponível</Badge> : state.latest_sha ? <Badge variant="secondary">Em dia</Badge> : null}
          </CardTitle>
          <CardDescription>Cada versão é um commit do main no GitHub.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Em uso</dt>
              <dd className="font-mono">{shortSha(state.current_sha)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Mais nova</dt>
              <dd className="font-mono">{shortSha(state.latest_sha)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Última verificação</dt>
              <dd>{when(state.checked_at)}</dd>
            </div>
          </dl>

          {state.check_error ? (
            <Alert variant="destructive">
              <AlertDescription>{state.check_error}</AlertDescription>
            </Alert>
          ) : null}

          {open ? (
            <UpdateProgress key={open.id} initial={{ id: open.id, kind: open.kind, status: open.status, step: open.step }} />
          ) : (
            <div className="grid gap-2">
              <UpdateButtons
                canCheck={status.canCheck}
                canUpdate={status.canUpdate}
                checkBlocked={status.checkBlocked}
                updateBlocked={status.updateBlocked}
                touchesDb={state.touches_db}
              />
              {blockedReason ? <p className="text-muted-foreground text-sm">{blockedReason}</p> : null}
            </div>
          )}
        </CardContent>
      </Card>

      {status.hasUpdate ? (
        <Card>
          <CardHeader>
            <CardTitle>O que muda</CardTitle>
            <CardDescription>
              {state.changes_total === 1 ? "1 mudança" : `${state.changes_total ?? state.changes.length} mudanças`} desde a versão em uso.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ul className="text-muted-foreground grid gap-1 text-sm">
              <li>{state.touches_db ? "Muda o banco de dados (o backup antes da atualização cobre isso)." : "Não muda o banco de dados."}</li>
              <li>
                {state.images_ready === true
                  ? "As imagens desta versão estão prontas: a atualização leva poucos minutos."
                  : state.images_ready === false
                    ? "As imagens desta versão não estão prontas: a VPS vai compilar (10 a 20 minutos)."
                    : "Não deu para conferir se as imagens desta versão estão prontas."}
              </li>
            </ul>
            <ol className="grid gap-2">
              {state.changes.map((c) => (
                <li key={c.sha} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="text-muted-foreground font-mono text-xs">{shortSha(c.sha)}</span>
                  <span>{c.title}</span>
                  {c.date ? <span className="text-muted-foreground text-xs">{when(c.date)}</span> : null}
                </li>
              ))}
            </ol>
            {(state.changes_total ?? 0) > state.changes.length ? (
              <p className="text-muted-foreground text-sm">E mais {(state.changes_total ?? 0) - state.changes.length} mudanças mais antigas.</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Histórico</CardTitle>
          <CardDescription>Os últimos 20 pedidos. O registro completo de cada atualização fica em /var/log na VPS.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {history.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum pedido ainda.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Resultado</TableHead>
                  <TableHead>Versão</TableHead>
                  <TableHead>Quem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{when(r.created_at)}</TableCell>
                    <TableCell>{r.kind === "atualizar" ? "Atualizar" : "Verificar"}</TableCell>
                    <TableCell className="max-w-sm">
                      <Badge variant={STATUS_VARIANT[r.status]}>{UPDATE_REQUEST_STATUS_LABELS[r.status]}</Badge>
                      {r.error ? <p className="text-muted-foreground mt-1 text-xs whitespace-normal">{r.error}</p> : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {r.from_sha ? `${shortSha(r.from_sha)} → ${shortSha(r.to_sha)}` : "—"}
                    </TableCell>
                    <TableCell className="text-xs">{r.requested_by_email ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {lastLog ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Registro da última atualização</summary>
              <pre className="bg-muted mt-2 max-h-96 overflow-auto rounded p-3 font-mono text-xs whitespace-pre-wrap">{lastLog.text}</pre>
            </details>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
