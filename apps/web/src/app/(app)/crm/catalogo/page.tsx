import { PackageIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { CATALOG_KIND_LABELS, can, formatMoney, type CatalogKind } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, FormDialog } from "@/components/form";
import { TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listCatalog } from "@/server/services/proposals";
import { deleteCatalogItemAction, saveCatalogItemAction } from "./actions";
import { CatalogFields } from "./catalog-fields";

export const metadata = { title: "Catálogo" };

export default async function CatalogPage() {
  const { ctx } = await requireOrg("leads.read");
  const items = await listCatalog(ctx);
  const manage = can(ctx.role, "catalog.manage");

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Catálogo"
        description="Produtos e serviços com preço. Entram nas propostas com um clique e o agente de IA consulta os preços daqui (ferramenta “Consultar catálogo”)."
        actions={
          manage ? (
            <FormDialog
              action={saveCatalogItemAction}
              title="Novo item do catálogo"
              trigger={
                <>
                  <PlusIcon /> Novo item
                </>
              }
              triggerSize="sm"
              submitLabel="Criar item"
              wide
            >
              <CatalogFields />
            </FormDialog>
          ) : null
        }
      />

      {items.length === 0 ? (
        <EmptyState title="Catálogo vazio" icon={PackageIcon}>
          {manage ? "Cadastre os produtos e serviços com o preço para montar propostas mais rápido." : "Peça a um gerente para cadastrar os produtos e serviços."}
        </EmptyState>
      ) : (
        <TableCard>
          <Table aria-label="Itens do catálogo">
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead className="text-right">Preço</TableHead>
                {manage ? (
                  <TableHead>
                    <span className="sr-only">Ações</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((i) => (
                <TableRow key={i.id} className={i.active ? undefined : "opacity-60"}>
                  <TableCell className="align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{i.name}</span>
                      {i.sku ? <code className="text-muted-foreground font-mono text-xs">{i.sku}</code> : null}
                      {i.active ? null : <Badge variant="secondary">Inativo</Badge>}
                    </div>
                    {i.description ? <p className="text-muted-foreground line-clamp-2 max-w-xl text-xs">{i.description}</p> : null}
                  </TableCell>
                  <TableCell className="align-top">{CATALOG_KIND_LABELS[i.kind as CatalogKind] ?? i.kind}</TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    {formatMoney({ amountCents: i.price_cents, currency: i.currency })}
                    <span className="text-muted-foreground block text-xs">por {i.unit}</span>
                  </TableCell>
                  {manage ? (
                    <TableCell className="align-top">
                      <div className="flex justify-end gap-1">
                        <FormDialog
                          action={saveCatalogItemAction}
                          title={`Editar “${i.name}”`}
                          trigger={
                            <>
                              <PencilIcon /> <span className="sr-only">Editar {i.name}</span>
                            </>
                          }
                          triggerVariant="ghost"
                          triggerSize="sm"
                          wide
                        >
                          <CatalogFields item={i} />
                        </FormDialog>
                        <ActionForm action={deleteCatalogItemAction} toastErrors>
                          <input type="hidden" name="id" value={i.id} />
                          <ConfirmSubmit size="sm" variant="ghost" message={`Apagar “${i.name}” do catálogo? As propostas já feitas não mudam.`} aria-label={`Apagar ${i.name}`}>
                            <Trash2Icon />
                          </ConfirmSubmit>
                        </ActionForm>
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </div>
  );
}
