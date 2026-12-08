import {
  AlertTriangleIcon,
  ArchiveIcon,
  DatabaseBackupIcon,
  HardDriveIcon,
  InfoIcon,
} from "lucide-react";
import {
  BACKUP_KEEP_DAILY,
  BACKUP_KEEP_WEEKLY,
  BACKUP_REQUEST_STATUS_LABELS,
  backupLabel,
  formatBytes,
  type BackupRequestStatus,
} from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/crm/ui";
import { StatCard } from "@/components/surfaces";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requirePlatformAdmin } from "@/server/session";
import { getBackupOverview } from "@/server/services/backups";
import { BackupsTable, type BackupRow } from "./backups-table";

export const metadata = { title: "Backups" };

/** A área da plataforma não tem fuso de empresa: horário de Brasília. */
const TZ = "America/Sao_Paulo";
const when = (d: Date | string | null) => (d ? formatDateTime(d, TZ) : "—");

const STATUS_VARIANT: Record<
  BackupRequestStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  pendente: "outline",
  rodando: "secondary",
  ok: "default",
  falhou: "destructive",
  expirado: "outline",
};

export default async function AdminBackups() {
  await requirePlatformAdmin();
  const o = await getBackupOverview();
  const canAct = o.vigia === "ok" && o.measured;
  const total = Number(o.disk.total ?? 0);
  const used = Number(o.disk.used ?? 0);
  const inBackups = Number(o.disk.backups ?? 0);
  const pct = (n: number) => (total > 0 ? Math.min(100, Math.max(0, (n / total) * 100)) : 0);
  const rows: BackupRow[] = o.backups.map((b) => ({
    ...b,
    whenLabel: when(b.takenAt),
    label: backupLabel(b.path, o.backups),
  }));

  return (
    <>
      <PageHeader
        icon="backups"
        eyebrow="Sistema"
        title="Backups"
        description={`Cópias do banco, dos arquivos e das sessões do WhatsApp, feitas todo dia às 03:30 nesta VPS. Ficam os ${BACKUP_KEEP_DAILY} últimos diários e os ${BACKUP_KEEP_WEEKLY} últimos semanais; os guardados ficam até você apagar.`}
      />
      {o.hasOpen ? <AutoRefresh ms={4000} /> : null}

      {o.vigia === "nunca" ? (
        <Alert>
          <InfoIcon aria-hidden />
          <AlertTitle>O vigia ainda não está instalado</AlertTitle>
          <AlertDescription>
            <p>
              É ele que mede o espaço e apaga ou guarda os backups na VPS. Para instalar, rode uma
              vez no terminal da VPS (ou peça ao Claude Code de lá):
            </p>
            <code className="bg-muted mt-1 block rounded px-2 py-1 font-mono text-xs">
              sudo bash /opt/vendzen/app/infra/vigia.sh --install
            </code>
          </AlertDescription>
        </Alert>
      ) : o.vigia === "sem_sinal" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>Sem sinal do vigia há {o.vigiaSilentMinutes} min</AlertTitle>
          <AlertDescription>
            Ele roda a cada minuto pelo cron da VPS. Confira no terminal:{" "}
            <code className="font-mono text-xs">
              sudo bash /opt/vendzen/app/infra/vigia.sh --status
            </code>
          </AlertDescription>
        </Alert>
      ) : !o.measured ? (
        <Alert>
          <InfoIcon aria-hidden />
          <AlertTitle>Medindo os backups</AlertTitle>
          <AlertDescription>
            O vigia mede a pasta no próximo giro (até 1 minuto). Recarregue a página em seguida.
          </AlertDescription>
        </Alert>
      ) : null}

      {o.disk.low ? (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>O disco da VPS está quase cheio</AlertTitle>
          <AlertDescription>
            Sobram {formatBytes(o.disk.free)}. Com o disco cheio o backup e o WhatsApp param: apague
            backups antigos (baixe antes os que quiser manter fora da VPS).
          </AlertDescription>
        </Alert>
      ) : null}

      <section aria-label="Espaço na VPS" className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Disco da VPS"
            value={o.disk.total === null ? "—" : formatBytes(o.disk.total)}
            hint={o.disk.used === null ? undefined : `${formatBytes(o.disk.used)} usados`}
            icon={HardDriveIcon}
          />
          <StatCard
            label="Livre"
            value={o.disk.free === null ? "—" : formatBytes(o.disk.free)}
            tone={o.disk.low ? "danger" : "neutral"}
            icon={HardDriveIcon}
          />
          <StatCard
            label="Backups ocupam"
            value={o.disk.backups === null ? "—" : formatBytes(o.disk.backups)}
            hint={
              o.measured
                ? `${o.backups.length} backup${o.backups.length === 1 ? "" : "s"} · medido em ${when(o.scannedAt)}`
                : undefined
            }
            icon={DatabaseBackupIcon}
          />
        </div>
        {total > 0 ? (
          <div
            role="img"
            aria-label={`Disco: ${formatBytes(used)} usados de ${formatBytes(total)}, sendo ${formatBytes(inBackups)} de backups.`}
            className="bg-muted flex h-3 overflow-hidden rounded-full"
          >
            <div className="bg-primary h-full" style={{ width: `${pct(inBackups)}%` }} />
            <div
              className="bg-muted-foreground/40 h-full"
              style={{ width: `${pct(Math.max(0, used - inBackups))}%` }}
            />
          </div>
        ) : null}
        {total > 0 ? (
          <p className="text-muted-foreground flex flex-wrap gap-x-4 text-xs">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="bg-primary size-2.5 rounded-full" /> Backups
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="bg-muted-foreground/40 size-2.5 rounded-full" /> Resto do
              sistema (app, banco, mídia)
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="bg-muted size-2.5 rounded-full ring-1 ring-border" />{" "}
              Livre
            </span>
          </p>
        ) : null}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Backups nesta VPS</CardTitle>
          <CardDescription>
            Marque os que quer apagar para liberar espaço. &quot;Guardar&quot; tira o backup da
            rotação: ele fica até você apagar. O mais novo e o completo mais novo ficam sempre. Para
            ter uma cópia fora da VPS, baixe pelo terminal (docs/operacao.md).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {o.measured && rows.length === 0 ? (
            <EmptyState title="Nenhum backup ainda" icon={ArchiveIcon}>
              O primeiro sai hoje às 03:30 (ou na próxima atualização).
            </EmptyState>
          ) : rows.length > 0 ? (
            <BackupsTable rows={rows} canAct={canAct} />
          ) : (
            <p className="text-muted-foreground text-sm">
              Aparece aqui depois que o vigia medir a pasta.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pedidos</CardTitle>
          <CardDescription>Os últimos 30 pedidos de apagar ou guardar.</CardDescription>
        </CardHeader>
        <CardContent>
          {o.history.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nenhum pedido ainda.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quando</TableHead>
                  <TableHead>Pedido</TableHead>
                  <TableHead>Resultado</TableHead>
                  <TableHead>Quem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {o.history.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{when(r.created_at)}</TableCell>
                    <TableCell>
                      {r.kind === "apagar" ? "Apagar" : "Guardar"} · {backupLabel(r.backup)}
                    </TableCell>
                    <TableCell className="max-w-sm">
                      <Badge variant={STATUS_VARIANT[r.status]}>
                        {BACKUP_REQUEST_STATUS_LABELS[r.status]}
                      </Badge>
                      {r.status === "ok" && r.kind === "apagar" && r.freed_bytes !== null ? (
                        <span className="text-muted-foreground ml-2 text-xs">
                          liberou {formatBytes(r.freed_bytes)}
                        </span>
                      ) : null}
                      {r.error ? (
                        <p className="text-muted-foreground mt-1 text-xs whitespace-normal">
                          {r.error}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs">{r.requested_by_email ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
