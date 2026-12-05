import { FILTER_BAR_CLASS } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { listOrganizations } from "@/server/services/platform-admin";
import { setOrgStatusAction } from "../actions";

export const metadata = { title: "Organizações" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

export default async function AdminOrganizations({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const orgs = await listOrganizations(q?.trim() || undefined);
  return (
    <>
      <PageHeader title="Organizações" description="Suspender bloqueia o acesso de todos os membros (os dados são mantidos)." />
      <form className={`${FILTER_BAR_CLASS} max-w-md`} role="search">
        <Input name="q" defaultValue={q} placeholder="Buscar por nome ou identificador" aria-label="Buscar organizações" />
        <Button type="submit" variant="outline">
          Buscar
        </Button>
      </form>
      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Criador</TableHead>
                <TableHead>Membros</TableHead>
                <TableHead>Criada</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orgs.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>
                    <span className="font-medium">{o.name}</span>
                    <span className="text-muted-foreground block text-xs">{o.slug}</span>
                  </TableCell>
                  <TableCell>{o.owner_email ?? "—"}</TableCell>
                  <TableCell className="tabular-nums">{o.members}</TableCell>
                  <TableCell>{fmt.format(new Date(o.created_at))}</TableCell>
                  <TableCell>
                    {o.status === "active" ? <Badge variant="secondary">Ativa</Badge> : <Badge variant="destructive">Suspensa</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    <form action={setOrgStatusAction}>
                      <input type="hidden" name="org_id" value={o.id} />
                      <input type="hidden" name="status" value={o.status === "active" ? "suspended" : "active"} />
                      <Button size="sm" variant={o.status === "active" ? "destructive" : "outline"} type="submit">
                        {o.status === "active" ? "Suspender" : "Reativar"}
                      </Button>
                    </form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
