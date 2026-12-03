import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import type { CaptureTemplate } from "@vendzen/core";
import { CaptureTable } from "@/components/automations/capture-table";
import { MappingEditor } from "@/components/automations/mapping-editor";
import { RevealAction, StatusDot } from "@/components/automations/shared";
import { SourceEditForm, type SourceInitial } from "@/components/automations/source-form";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { automationEditorOptions } from "@/server/services/automations";
import { getWebhookSource, lastCapturePayload, listCaptures } from "@/server/services/capture";
import { orgPrefs } from "@/server/services/crm-common";
import { reprocessCaptureAction, rotateSourceSecretAction, rotateSourceTokenAction, saveMappingAction, testSourceAction, updateSourceAction } from "../../actions";

export const metadata = { title: "Fonte de captação" };

const CURL = `curl -X POST "SUA_URL" \\
  -H "Content-Type: application/json" \\
  -d '{"nome":"Maria Souza","telefone":"11987654321","email":"maria@exemplo.com","mensagem":"Quero um orçamento"}'`;

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("capture.manage");
  const { id } = await params;
  const [source, options, prefs, captures, sample] = await Promise.all([
    getWebhookSource(ctx, id),
    automationEditorOptions(ctx),
    orgPrefs(ctx),
    listCaptures(ctx, { source_id: id, limit: 20 }),
    lastCapturePayload(ctx, id),
  ]);
  const initial: SourceInitial = {
    id: source.id,
    name: source.name,
    kind: source.kind,
    template: source.template,
    pipeline_id: source.pipeline_id,
    stage_id: source.stage_id,
    lead_mode: source.lead_mode,
    owner_mode: source.owner_mode,
    owner_user_id: source.owner_user_id,
    owner_pool: source.owner_pool ?? [],
    tags: source.tags ?? [],
    legal_basis: source.legal_basis,
    consent_text: source.consent_text ?? "",
    active: source.active,
    require_hmac: source.require_hmac,
  };

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["capture"]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <Link href="/canais/automacoes/captacao" className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline">
            <ArrowLeftIcon className="size-4" /> Receber dados
          </Link>
          <h2 className="inline-flex items-center gap-2 text-lg font-semibold">
            <StatusDot tone={source.active ? "ok" : "muted"} /> {source.name}
          </h2>
          <p className="text-muted-foreground text-sm">
            URL terminada em …{source.token_last4}
            {source.active ? "" : " · desativada (responde 410)"}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <ActionForm action={testSourceAction} toastErrors>
            <input type="hidden" name="id" value={source.id} />
            <SubmitButton size="sm">Mandar lead de teste</SubmitButton>
          </ActionForm>
          <RevealAction
            action={rotateSourceTokenAction}
            id={source.id}
            label="Gerar nova URL"
            confirm="Gerar uma URL nova? A atual para de funcionar na hora: atualize a ferramenta que manda os dados."
            title="Nova URL gerada"
            description="A anterior já não funciona. Copie agora: não aparece de novo."
            fields={[{ key: "url", label: "URL (POST)" }, ...(source.kind === "formulario" ? [{ key: "form_html", label: "Formulário HTML", multiline: true }] : [])]}
          />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recebidos</CardTitle>
          <CardDescription>Os 20 últimos. Ignorado = sem telefone/e-mail, spam ou fonte desativada; dá para processar de novo por 30 dias.</CardDescription>
        </CardHeader>
        <CardContent>
          <CaptureTable rows={captures} timezone={prefs.timezone} showSource={false} reprocess={reprocessCaptureAction} />
          {captures.length >= 20 ? (
            <Button asChild variant="link" size="sm" className="mt-2 px-0">
              <Link href={`/canais/automacoes/atividade?fonte=${source.id}`}>Ver todos</Link>
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {source.kind === "webhook" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Mapeamento dos campos</CardTitle>
            <CardDescription>Diga onde está cada informação no que a ferramenta manda. A coluna da direita mostra o resultado com o exemplo.</CardDescription>
          </CardHeader>
          <CardContent>
            <MappingEditor
              sourceId={source.id}
              template={source.template as CaptureTemplate}
              mapping={(source.mapping ?? {}) as Record<string, string>}
              sample={sample}
              customKeys={options.customFields.map((f) => ({ key: f.key, label: f.label }))}
              action={saveMappingAction}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Configuração</CardTitle>
        </CardHeader>
        <CardContent>
          <SourceEditForm options={{ pipelines: options.pipelines, members: options.members }} initial={initial} action={updateSourceAction} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Como integrar</CardTitle>
          <CardDescription>POST em JSON, formulário (x-www-form-urlencoded) ou multipart. Até 64 KB por envio, 120 por minuto.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <pre className="bg-muted overflow-x-auto rounded-md p-3 text-xs">{CURL}</pre>
          <p className="text-muted-foreground">
            Mande <code>Idempotency-Key</code> (ou um campo <code>id</code>) para o mesmo envio repetido não duplicar. Resposta 202 = recebido; o processamento acontece em segundos.
          </p>
          {source.require_hmac ? (
            <div className="grid gap-2">
              <p>
                Assinatura exigida: cabeçalho <code>X-Vendzen-Signature</code> com o HMAC-SHA256 (hex) do corpo cru, usando o segredo. Sem ela, a URL responde 401.
              </p>
              <RevealAction
                action={rotateSourceSecretAction}
                id={source.id}
                label="Gerar novo segredo"
                confirm="Gerar um segredo novo? O atual para de valer na hora."
                title="Novo segredo de assinatura"
                fields={[{ key: "secret", label: "Segredo" }]}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
