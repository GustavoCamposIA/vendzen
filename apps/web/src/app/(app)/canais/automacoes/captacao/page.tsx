import Link from "next/link";
import { CAPTURE_TEMPLATES, type CaptureTemplate } from "@vendzen/core";
import { CreateSourceDialog } from "@/components/automations/source-form";
import { RevealAction, StatusDot } from "@/components/automations/shared";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { automationEditorOptions } from "@/server/services/automations";
import { listWebhookSources } from "@/server/services/capture";
import { orgPrefs } from "@/server/services/crm-common";
import { createSourceAction, deleteSourceAction, rotateSourceTokenAction, testSourceAction, toggleSourceAction } from "../actions";

export const metadata = { title: "Receber dados" };

function when(d: Date | string | null, tz: string) {
  if (!d) return "nada ainda";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(new Date(d));
}

export default async function CapturePage() {
  const { ctx } = await requireOrg("capture.manage");
  const [sources, options, prefs] = await Promise.all([listWebhookSources(ctx), automationEditorOptions(ctx), orgPrefs(ctx)]);
  const sourceOptions = { pipelines: options.pipelines, members: options.members };

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["capture"]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">
          Formulário do site, Elementor, Typeform, RD Station, Zapier, n8n: cada fonte tem uma URL própria. O que chega vira contato e lead no funil, sem duplicar quem já existe, e dispara as automações de
          “Lead chegou por formulário/webhook”.
        </p>
        {options.pipelines.length ? (
          <CreateSourceDialog options={sourceOptions} action={createSourceAction} />
        ) : (
          <Button asChild size="sm" variant="outline">
            <Link href="/configuracoes/funis">Crie um funil primeiro</Link>
          </Button>
        )}
      </div>

      {sources.length === 0 ? (
        <EmptyState title="Nenhuma fonte ainda">
          Crie uma fonte, copie a URL (ou o formulário pronto) e cole na sua ferramenta. Dá para mandar um lead de teste daqui mesmo.
        </EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fonte</TableHead>
                  <TableHead>Vai para</TableHead>
                  <TableHead>Último recebimento</TableHead>
                  <TableHead>7 dias</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sources.map((s) => (
                  <TableRow key={s.id} className="align-top">
                    <TableCell className="max-w-xs">
                      <span className="inline-flex items-center gap-1.5">
                        <StatusDot tone={s.active ? (s.problems_7d ? "warn" : "ok") : "muted"} />
                        <Link href={`/canais/automacoes/captacao/${s.id}`} className="font-medium underline-offset-4 hover:underline">
                          {s.name}
                        </Link>
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {CAPTURE_TEMPLATES[s.template as CaptureTemplate] ?? s.template} · URL …{s.token_last4}
                        {s.active ? "" : " · desativada"}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm">
                      {s.pipeline_name} → {s.stage_name}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{when(s.last_received_at, prefs.timezone)}</TableCell>
                    <TableCell className="text-sm">
                      {s.processed_7d ?? 0} leads
                      {s.problems_7d ? (
                        <Link href={`/canais/automacoes/atividade?fonte=${s.id}`} className="text-destructive block text-xs underline-offset-4 hover:underline">
                          {s.problems_7d} com problema
                        </Link>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-1">
                        <ActionForm action={testSourceAction} toastErrors>
                          <input type="hidden" name="id" value={s.id} />
                          <SubmitButton size="sm" variant="outline">
                            Testar
                          </SubmitButton>
                        </ActionForm>
                        <Button asChild size="sm" variant="ghost">
                          <Link href={`/canais/automacoes/captacao/${s.id}`}>Configurar</Link>
                        </Button>
                        <ActionForm action={toggleSourceAction} toastErrors>
                          <input type="hidden" name="id" value={s.id} />
                          <input type="hidden" name="active" value={s.active ? "false" : "true"} />
                          <SubmitButton size="sm" variant="ghost">
                            {s.active ? "Desativar" : "Ativar"}
                          </SubmitButton>
                        </ActionForm>
                        <ActionForm action={deleteSourceAction} toastErrors>
                          <input type="hidden" name="id" value={s.id} />
                          <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message={`Excluir a fonte “${s.name}”? A URL para de funcionar. Contatos e leads já criados ficam.`}>
                            Excluir
                          </ConfirmSubmit>
                        </ActionForm>
                      </div>
                      <div className="mt-2 flex justify-end">
                        <RevealAction
                          action={rotateSourceTokenAction}
                          id={s.id}
                          label="Gerar nova URL"
                          variant="ghost"
                          confirm="Gerar uma URL nova? A atual para de funcionar na hora: atualize a ferramenta que manda os dados."
                          title="Nova URL gerada"
                          description="A anterior já não funciona. Copie agora: não aparece de novo."
                          fields={[
                            { key: "url", label: "URL (POST)" },
                            ...(s.kind === "formulario" ? [{ key: "form_html", label: "Formulário HTML", multiline: true }] : []),
                          ]}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
