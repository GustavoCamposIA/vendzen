import { Building2Icon, CirclePauseIcon, CircleCheckIcon, SearchIcon, UsersIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { FILTER_BAR_CLASS, Initials, StatCard, TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requirePlatformAdmin } from "@/server/session";
import { listOrganizations } from "@/server/services/platform-admin";
import { setOrgStatusAction } from "../actions";

export const metadata = { title: "Organizações" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeZone: "America/Sao_Paulo" });
const NUM = new Intl.NumberFormat("pt-BR");

export default async function AdminOrganizations({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requirePlatformAdmin();
  const { q } = await searchParams;
  const search = q?.trim() || undefined;
  const orgs = await listOrganizations(search);
  const active = orgs.filter((o) => o.status === "active").length;
  const members = orgs.reduce((s, o) => s + o.members, 0);

  return (
    <>
      <PageHeader
        icon="building"
        eyebrow="Clientes"
        title="Organizações"
        description="As empresas da instalação. Suspender bloqueia o acesso de todos os membros (os dados são mantidos)."
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label={search ? "Encontradas" : "Organizações"} value={NUM.format(orgs.length)} icon={Building2Icon} tone="primary" />
        <StatCard label="Ativas" value={NUM.format(active)} hint={`${NUM.format(orgs.length - active)} suspensas`} icon={CircleCheckIcon} tone="lime" />
        <StatCard label="Pessoas nelas" value={NUM.format(members)} hint="vínculos ativos" icon={UsersIcon} tone="neutral" />
      </div>

      <form className={`${FILTER_BAR_CLASS} max-w-lg`} role="search">
        <div className="relative flex-1">
          <SearchIcon aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input name="q" defaultValue={q} placeholder="Buscar por nome ou identificador" aria-label="Buscar organizações" className="pl-8" />
        </div>
        <Button type="submit" variant="outline">
          Buscar
        </Button>
      </form>

      {orgs.length === 0 ? (
        <EmptyState icon={Building2Icon} title={search ? "Nenhuma organização encontrada" : "Nenhuma organização ainda"}>
          {search ? "Tente outro nome ou identificador." : "Quando alguém criar uma empresa, ela aparece aqui."}
        </EmptyState>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="pl-4">Organização</TableHead>
                <TableHead>Criador</TableHead>
                <TableHead className="text-right">Membros</TableHead>
                <TableHead>Criada</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Ações</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orgs.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-3">
                      <Initials name={o.name} className="size-8" />
                      <div className="min-w-0">
                        <span className="block truncate font-medium">{o.name}</span>
                        <span className="text-muted-foreground block truncate font-mono text-xs">{o.slug}</span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{o.owner_email ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{o.members}</TableCell>
                  <TableCell className="text-muted-foreground">{fmt.format(new Date(o.created_at))}</TableCell>
                  <TableCell>
                    {o.status === "active" ? (
                      <Badge variant="success">
                        <CircleCheckIcon aria-hidden /> Ativa
                      </Badge>
                    ) : (
                      <Badge variant="warning">
                        <CirclePauseIcon aria-hidden /> Suspensa
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <form action={setOrgStatusAction}>
                      <input type="hidden" name="org_id" value={o.id} />
                      <input type="hidden" name="status" value={o.status === "active" ? "suspended" : "active"} />
                      <Button size="sm" variant={o.status === "active" ? "ghost" : "outline"} type="submit" className={o.status === "active" ? "text-destructive hover:text-destructive" : undefined}>
                        {o.status === "active" ? "Suspender" : "Reativar"}
                        <span className="sr-only"> {o.name}</span>
                      </Button>
                    </form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </>
  );
}
