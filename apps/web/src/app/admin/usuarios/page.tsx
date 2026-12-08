import { SearchIcon, ShieldCheckIcon, UserPlusIcon, UsersIcon, UserXIcon } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { FILTER_BAR_CLASS, Initials, StatCard, TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requirePlatformAdmin } from "@/server/session";
import { listUsers } from "@/server/services/platform-admin";

export const metadata = { title: "Usuários" };

const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeZone: "America/Sao_Paulo" });
const NUM = new Intl.NumberFormat("pt-BR");
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requirePlatformAdmin();
  const { q } = await searchParams;
  const search = q?.trim() || undefined;
  const users = await listUsers(search);
  const since = new Date().getTime() - MONTH_MS;
  const recent = users.filter((u) => new Date(u.created_at).getTime() >= since).length;
  const admins = users.filter((u) => u.is_platform_admin).length;
  const orphans = users.filter((u) => u.orgs === 0).length;

  return (
    <>
      <PageHeader
        icon="users"
        eyebrow="Clientes"
        title="Usuários"
        description="Contas da instalação. Admin da plataforma se concede só pela linha de comando do servidor (admin-grant.sh)."
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={search ? "Encontrados" : "Usuários"} value={NUM.format(users.length)} icon={UsersIcon} tone="primary" />
        <StatCard label="Novos" value={NUM.format(recent)} hint="nos últimos 30 dias" icon={UserPlusIcon} tone="lime" />
        <StatCard label="Admins da plataforma" value={NUM.format(admins)} icon={ShieldCheckIcon} tone="neutral" />
        <StatCard label="Sem empresa" value={NUM.format(orphans)} hint="conta criada, sem vínculo ativo" icon={UserXIcon} tone="neutral" />
      </div>

      <form className={`${FILTER_BAR_CLASS} max-w-lg`} role="search">
        <div className="relative flex-1">
          <SearchIcon aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input name="q" defaultValue={q} placeholder="Buscar por nome ou e-mail" aria-label="Buscar usuários" className="pl-8" />
        </div>
        <Button type="submit" variant="outline">
          Buscar
        </Button>
      </form>

      {users.length === 0 ? (
        <EmptyState icon={UsersIcon} title={search ? "Nenhum usuário encontrado" : "Nenhum usuário ainda"}>
          {search ? "Tente outro nome ou e-mail." : "As contas criadas aparecem aqui."}
        </EmptyState>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="pl-4">Pessoa</TableHead>
                <TableHead className="text-right">Organizações</TableHead>
                <TableHead className="pr-4">Conta criada</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-3">
                      <Initials name={u.full_name || u.email || "?"} className="size-8" />
                      <div className="min-w-0">
                        <span className="flex items-center gap-2 font-medium">
                          <span className="truncate">{u.full_name || "—"}</span>
                          {u.is_platform_admin ? (
                            <Badge>
                              <ShieldCheckIcon aria-hidden /> admin
                            </Badge>
                          ) : null}
                        </span>
                        <span className="text-muted-foreground block truncate text-xs">{u.email ?? "—"}</span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {u.orgs > 0 ? u.orgs : <span className="text-muted-foreground">nenhuma</span>}
                  </TableCell>
                  <TableCell className="text-muted-foreground pr-4">{fmt.format(new Date(u.created_at))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </>
  );
}
