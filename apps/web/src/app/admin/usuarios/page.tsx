import { FILTER_BAR_CLASS } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { listUsers } from "@/server/services/platform-admin";

export const metadata = { title: "Usuários" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" });

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const users = await listUsers(q?.trim() || undefined);
  return (
    <>
      <PageHeader
        title="Usuários"
        description="Contas da instalação. Platform admins são concedidos só pela linha de comando (pnpm admin:grant)."
      />
      <form className={`${FILTER_BAR_CLASS} max-w-md`} role="search">
        <Input name="q" defaultValue={q} placeholder="Buscar por nome ou e-mail" aria-label="Buscar usuários" />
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
                <TableHead>E-mail</TableHead>
                <TableHead>Organizações</TableHead>
                <TableHead>Criado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">
                    {u.full_name || "—"} {u.is_platform_admin ? <Badge>admin</Badge> : null}
                  </TableCell>
                  <TableCell>{u.email}</TableCell>
                  <TableCell className="tabular-nums">{u.orgs}</TableCell>
                  <TableCell>{fmt.format(new Date(u.created_at))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
