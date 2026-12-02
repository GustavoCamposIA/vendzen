import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { Field, FormDialog } from "@/components/form";
import { requireOrg } from "@/server/session";
import { listPipelines } from "@/server/services/pipelines";
import { createPipelineAction } from "@/app/(app)/crm/actions";

export const metadata = { title: "Funis" };

export default async function PipelinesSettingsPage() {
  const { ctx } = await requireOrg("pipelines.manage");
  const pipelines = await listPipelines(ctx, { includeArchived: true });
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Funis"
        description="Etapas, probabilidades, motivos de perda e tarefas automáticas de cada funil. O vocabulário adapta o sistema ao seu negócio (paciente, comprador, aluno…)."
        actions={
          <FormDialog
            action={createPipelineAction}
            title="Novo funil"
            description="Começa com as etapas Novo, Em andamento, Ganho e Perdido — ajuste depois."
            trigger={
              <>
                <PlusIcon /> Novo funil
              </>
            }
            triggerSize="sm"
            submitLabel="Criar"
          >
            <Field label="Nome" name="name" required placeholder="Ex.: Pós-venda" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Como chamar um lead" name="lead_singular" defaultValue="Lead" />
              <Field label="No plural" name="lead_plural" defaultValue="Leads" />
              <Field label="Etapa de ganho" name="won" defaultValue="Ganho" />
              <Field label="Etapa de perda" name="lost" defaultValue="Perdido" />
            </div>
          </FormDialog>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>Funis da organização</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Vocabulário</TableHead>
                <TableHead className="text-right">Leads abertos</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pipelines.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <Link href={`/configuracoes/funis/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                      {p.name}
                    </Link>
                    {p.is_default ? <Badge variant="secondary" className="ml-2">Padrão</Badge> : null}
                    {p.archived_at ? <Badge variant="outline" className="ml-2">Arquivado</Badge> : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {p.vocabulary.lead_singular} · {p.vocabulary.won} / {p.vocabulary.lost}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{p.open_leads ?? 0}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
