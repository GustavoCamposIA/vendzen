import Link from "next/link";
import { redirect } from "next/navigation";
import { can } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { requireOrg } from "@/server/session";
import { listPipelines } from "@/server/services/pipelines";

export const metadata = { title: "Funil" };

/** /crm/funil → funil padrão. */
export default async function FunnelIndexPage() {
  const { ctx } = await requireOrg("leads.read");
  const pipelines = await listPipelines(ctx);
  const target = pipelines.find((p) => p.is_default) ?? pipelines[0];
  if (target) redirect(`/crm/funil/${target.slug}`);
  return (
    <>
      <PageHeader title="Funil" />
      <EmptyState title="Nenhum funil ativo">
        {can(ctx.role, "pipelines.manage") ? (
          <Button asChild className="mt-3" size="sm">
            <Link href="/configuracoes/funis">Criar um funil</Link>
          </Button>
        ) : (
          "Peça a um gerente para criar um funil."
        )}
      </EmptyState>
    </>
  );
}
