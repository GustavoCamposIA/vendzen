import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { IMPORT_TARGETS, can, isAppError, uuidSchema } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, Field, SELECT_CLASS, SelectField, SubmitButton } from "@/components/form";
import { AutoRefresh } from "@/components/auto-refresh";
import { ImportStatusBadge } from "@/components/crm/import-status";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listCustomFieldDefs, listMemberOptions, orgPrefs } from "@/server/services/crm-common";
import { getImport } from "@/server/services/imports";
import { listOpenStageOptions } from "@/server/services/pipelines";
import { cancelImportAction, queueImportAction } from "../../../actions";

export const metadata = { title: "Importação" };

export default async function ImportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, user } = await requireOrg("contacts.import");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const imp = await getImport(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const prefs = await orgPrefs(ctx);

  const back = (
    <div>
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/crm/contatos/importar">
          <ArrowLeftIcon /> Importações
        </Link>
      </Button>
    </div>
  );

  if (imp.status === "mapping") {
    const [defs, members, stages] = await Promise.all([
      listCustomFieldDefs(ctx, "contact"),
      listMemberOptions(ctx),
      listOpenStageOptions(ctx),
    ]);
    const targets = [
      ...Object.entries(IMPORT_TARGETS).map(([value, label]) => ({ value, label })),
      ...defs.filter((d) => !d.archived_at).map((d) => ({ value: `custom:${d.key}`, label: `Campo: ${d.label}` })),
    ];
    return (
      <div className="grid gap-6">
        {back}
        <PageHeader title={`Importar ${imp.file_name}`} description={`${imp.total_rows.toLocaleString("pt-BR")} ${imp.total_rows === 1 ? "linha encontrada" : "linhas encontradas"}.`} />
        <ActionForm action={queueImportAction} className="grid gap-6">
          <input type="hidden" name="id" value={imp.id} />
          <Card>
            <CardHeader>
              <CardTitle>2. Diga o que é cada coluna</CardTitle>
              <CardDescription>Sugerimos pelo nome da coluna. Nome e telefone ou e-mail são obrigatórios.</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Coluna do arquivo</TableHead>
                    <TableHead>Vai para</TableHead>
                    <TableHead>Exemplos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {imp.headers.map((h, i) => (
                    <TableRow key={`${h}-${i}`}>
                      <TableCell className="font-medium">{h}</TableCell>
                      <TableCell>
                        <label className="sr-only" htmlFor={`map-${i}`}>
                          Destino da coluna {h}
                        </label>
                        <select id={`map-${i}`} name="mapping" defaultValue={imp.mapping[i] ?? "ignore"} className={`${SELECT_CLASS} w-56`}>
                          {targets.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </TableCell>
                      <TableCell className="text-muted-foreground max-w-72 truncate text-xs">
                        {imp.preview
                          .map((r) => r[i])
                          .filter(Boolean)
                          .slice(0, 3)
                          .join(" · ")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>3. Opções</CardTitle>
            </CardHeader>
            <CardContent className="grid max-w-xl gap-4">
              <SelectField
                label="Se o contato já existir (mesmo telefone, CPF ou e-mail)"
                name="on_duplicate"
                defaultValue="skip"
                options={[
                  { value: "skip", label: "Pular a linha" },
                  { value: "update", label: "Completar os campos vazios" },
                ]}
              />
              <Field label="Etiquetas para todos" name="default_tags" placeholder="importado-2026" hint="Separe por vírgula." />
              {can(ctx.role, "leads.assign") ? (
                <SelectField
                  label="Responsável pelos contatos"
                  name="owner_user_id"
                  defaultValue=""
                  placeholder="Sem responsável"
                  options={members.map((m) => ({ value: m.id, label: m.name }))}
                />
              ) : (
                <input type="hidden" name="owner_user_id" value={user.id} />
              )}
              <SelectField
                label="Criar um lead para cada contato novo"
                name="create_lead_stage_id"
                defaultValue=""
                placeholder="Não criar leads"
                options={stages}
              />
            </CardContent>
          </Card>
          <div className="flex gap-2">
            <SubmitButton pendingLabel="Enviando…">
              Importar {imp.total_rows.toLocaleString("pt-BR")} {imp.total_rows === 1 ? "linha" : "linhas"}
            </SubmitButton>
          </div>
        </ActionForm>
        <form action={cancelImportAction}>
          <input type="hidden" name="id" value={imp.id} />
          <Button type="submit" variant="ghost" size="sm">
            Cancelar importação
          </Button>
        </form>
      </div>
    );
  }

  const running = imp.status === "queued" || imp.status === "running";
  const pct = imp.total_rows ? Math.round((imp.processed_rows / imp.total_rows) * 100) : 0;
  return (
    <div className="grid gap-6">
      {back}
      {running ? <AutoRefresh ms={2000} /> : null}
      <PageHeader title={imp.file_name} description={`Enviada em ${formatDateTime(imp.created_at, prefs.timezone)}.`} />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Situação <ImportStatusBadge status={imp.status} />
          </CardTitle>
          {running ? <CardDescription>Você pode sair desta página: a importação continua em segundo plano.</CardDescription> : null}
        </CardHeader>
        <CardContent className="grid gap-4">
          <div>
            <div
              className="bg-muted h-2 overflow-hidden rounded-full"
              role="progressbar"
              aria-label="Progresso da importação"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <div className="bg-primary h-full transition-all" style={{ width: `${pct}%` }} />
            </div>
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {imp.processed_rows.toLocaleString("pt-BR")} de {imp.total_rows.toLocaleString("pt-BR")} linhas ({pct}%)
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            {[
              ["Criados", imp.created_count],
              ["Atualizados", imp.updated_count],
              ["Pulados (já existiam)", imp.skipped_count],
              ["Com erro", imp.error_count],
            ].map(([label, n]) => (
              <div key={label} className="rounded-lg border p-3">
                <dt className="text-muted-foreground text-xs">{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{Number(n).toLocaleString("pt-BR")}</dd>
              </div>
            ))}
          </dl>
          {imp.status === "done" ? (
            <div>
              <Button asChild size="sm">
                <Link href="/crm/contatos">Ver contatos</Link>
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
      {imp.errors.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Erros e avisos</CardTitle>
            <CardDescription>Linhas com erro não foram importadas; avisos indicam campos ignorados.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">Linha</TableHead>
                  <TableHead>Mensagem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {imp.errors.map((e, i) => (
                  <TableRow key={i}>
                    <TableCell className="tabular-nums">{e.row}</TableCell>
                    <TableCell>{e.message}</TableCell>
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
