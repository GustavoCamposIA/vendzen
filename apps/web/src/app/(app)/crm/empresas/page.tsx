import Link from "next/link";
import { Building2Icon, PlusIcon } from "lucide-react";
import { can, formatCnpj, formatPhone } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { Field, FormDialog, SELECT_CLASS } from "@/components/form";
import { CompanyFields } from "@/components/crm/company-fields";
import { FILTER_BAR_CLASS, TableCard } from "@/components/surfaces";
import { CustomFieldInputs, EmptyState, TagList } from "@/components/crm/ui";
import { requireOrg } from "@/server/session";
import { listCompanies } from "@/server/services/companies";
import { listCustomFieldDefs } from "@/server/services/crm-common";
import { createCompanyAction } from "../actions";

export const metadata = { title: "Empresas" };

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<{ q?: string; cursor?: string }> }) {
  const { ctx } = await requireOrg("companies.read");
  const sp = await searchParams;
  const [result, defs] = await Promise.all([
    listCompanies(ctx, { q: sp.q || undefined, cursor: sp.cursor, limit: 50 }),
    listCustomFieldDefs(ctx, "company"),
  ]);
  const nextHref = result.nextCursor
    ? `/crm/empresas?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), cursor: result.nextCursor })}`
    : null;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Empresas"
        description="Clientes pessoa jurídica e as pessoas de contato de cada uma."
        actions={
          can(ctx.role, "companies.write") ? (
            <FormDialog
              action={createCompanyAction}
              title="Nova empresa"
              trigger={
                <>
                  <PlusIcon /> Nova empresa
                </>
              }
              triggerSize="sm"
              submitLabel="Criar"
              wide
            >
              <Field label="Nome" name="name" required />
              <CompanyFields />
              <CustomFieldInputs defs={defs} />
            </FormDialog>
          ) : null
        }
      />
      <form className={FILTER_BAR_CLASS} role="search" aria-label="Buscar empresas">
        <div className="grid gap-1">
          <label htmlFor="q" className="text-muted-foreground text-xs">
            Buscar
          </label>
          <input id="q" name="q" defaultValue={sp.q} placeholder="Nome, razão social ou CNPJ" className={`${SELECT_CLASS} w-72`} />
        </div>
        <Button type="submit" size="sm" variant="outline">
          Buscar
        </Button>
      </form>
      {result.items.length ? (
        <TableCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nome</TableHead>
              <TableHead>CNPJ</TableHead>
              <TableHead className="hidden md:table-cell">Telefone</TableHead>
              <TableHead className="hidden lg:table-cell">Etiquetas</TableHead>
              <TableHead className="text-right">Pessoas</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.items.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="flex items-center gap-2.5">
                  <span aria-hidden className="bg-accent text-primary flex size-8 shrink-0 items-center justify-center rounded-lg"><Building2Icon className="size-4" /></span>
                  <span>
                  <Link href={`/crm/empresas/${c.id}`} className="hover:text-primary font-medium underline-offset-4 hover:underline">
                    {c.name}
                  </Link>
                  {c.legal_name && c.legal_name !== c.name ? <p className="text-muted-foreground text-xs">{c.legal_name}</p> : null}
                  </span>
                  </span>
                </TableCell>
                <TableCell className="tabular-nums">{c.cnpj ? formatCnpj(c.cnpj) : "—"}</TableCell>
                <TableCell className="hidden md:table-cell">{c.phone_e164 ? formatPhone(c.phone_e164) : "—"}</TableCell>
                <TableCell className="hidden lg:table-cell">
                  <TagList tags={c.tags} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{c.people ?? 0}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </TableCard>
      ) : (
        <EmptyState title={sp.q ? "Nenhuma empresa encontrada" : "Nenhuma empresa ainda"} />
      )}
      {nextHref ? (
        <div className="flex justify-end">
          <Button asChild variant="outline" size="sm">
            <Link href={nextHref}>Próxima página</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
