import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { ImportStatusBadge } from "@/components/crm/import-status";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { listImports } from "@/server/services/imports";
import { uploadImportAction } from "../../actions";

export const metadata = { title: "Importar contatos" };

export default async function ImportPage() {
  const { ctx } = await requireOrg("contacts.import");
  const [imports, prefs] = await Promise.all([listImports(ctx), orgPrefs(ctx)]);
  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/crm/contatos">
            <ArrowLeftIcon /> Contatos
          </Link>
        </Button>
      </div>
      <PageHeader title="Importar contatos" description="Traga sua base de uma planilha. Você escolhe as colunas antes de importar." />
      <Card>
        <CardHeader>
          <CardTitle>1. Envie o arquivo</CardTitle>
          <CardDescription>
            CSV (separado por vírgula ou ponto e vírgula) ou Excel (.xlsx), até 15 MB e 100 mil linhas. A primeira linha deve ter os
            nomes das colunas. Duplicados são reconhecidos pelo telefone, CPF ou e-mail.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={uploadImportAction} className="grid max-w-md gap-3">
            <Field label="Arquivo" name="file" type="file" accept=".csv,.txt,.xlsx" required />
            <div>
              <SubmitButton pendingLabel="Lendo o arquivo…">Continuar</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      {imports.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Importações recentes</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Arquivo</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead className="text-right">Linhas</TableHead>
                  <TableHead className="text-right">Criados</TableHead>
                  <TableHead className="text-right">Erros</TableHead>
                  <TableHead>Quando</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {imports.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>
                      <Link href={`/crm/contatos/importar/${i.id}`} className="font-medium underline-offset-4 hover:underline">
                        {i.file_name}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <ImportStatusBadge status={i.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{i.total_rows}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.created_count}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.error_count}</TableCell>
                    <TableCell>
                      {formatDateTime(i.created_at, prefs.timezone)}
                      {i.created_by_name ? <span className="text-muted-foreground"> · {i.created_by_name}</span> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
