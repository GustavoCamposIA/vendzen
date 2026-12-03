import Link from "next/link";
import { AI_CREDENTIAL_STATUS_LABELS, AI_PROVIDER_LABELS, DEFAULT_AI_MODEL } from "@leadify/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { AutoRefresh } from "@/components/auto-refresh";
import { ActionForm, ConfirmSubmit, Field, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listCredentials } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { deleteCredentialAction, saveCredentialAction } from "./actions";

export const metadata = { title: "IA: chave e modelo" };

export default async function AiProviderPage() {
  const { ctx } = await requireOrg("ai.credentials");
  const [credentials, prefs] = await Promise.all([listCredentials(ctx), orgPrefs(ctx)]);
  const current = credentials.find((c) => c.provider === "anthropic") ?? credentials.find((c) => c.in_use);
  const statusVariant = current?.status === "valid" ? "default" : current?.status === "invalid" ? "destructive" : "secondary";

  return (
    <div className="grid max-w-3xl gap-6">
      {current?.status === "unchecked" ? <AutoRefresh ms={2000} /> : null}
      <PageHeader
        title="IA: chave e modelo"
        description="O agente de IA usa a sua conta da Anthropic: a cobrança dos tokens vem direto para você. A chave fica cifrada e ninguém, nem a equipe do Leadify, consegue lê-la depois de salva."
      />

      <Card>
        <CardHeader>
          <CardTitle>Chave da Anthropic</CardTitle>
          <CardDescription>
            Crie em console.anthropic.com → API Keys e cole aqui. Sem chave válida, a IA não responde e as conversas ficam com a equipe.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {current ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
              <span className="font-medium">{current.name}</span>
              <span className="text-muted-foreground font-mono">••••{current.key_last4}</span>
              <Badge variant={statusVariant}>{AI_CREDENTIAL_STATUS_LABELS[current.status]}</Badge>
              <span className="text-muted-foreground text-xs">{AI_PROVIDER_LABELS[current.provider]}</span>
              {current.checked_at ? (
                <span className="text-muted-foreground text-xs">verificada em {formatDateTime(current.checked_at, prefs.timezone)}</span>
              ) : null}
              {current.status === "invalid" && current.status_detail ? (
                <p className="text-destructive w-full text-xs">{current.status_detail}</p>
              ) : null}
              <ActionForm action={deleteCredentialAction} toastErrors className="ml-auto">
                <input type="hidden" name="id" value={current.id} />
                <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message="Remover a chave? A IA para de responder na hora.">
                  Remover
                </ConfirmSubmit>
              </ActionForm>
            </div>
          ) : null}
          <ActionForm action={saveCredentialAction} resetOnSuccess className="grid gap-4">
            <Field
              label={current ? "Trocar a chave" : "Chave de API"}
              name="api_key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder="sk-ant-…"
              hint="Depois de salva, só os 4 últimos caracteres ficam visíveis."
            />
            <Field label="Nome (para você reconhecer)" name="name" maxLength={80} defaultValue={current?.name ?? "Chave principal"} />
            <div>
              <SubmitButton>{current ? "Trocar chave" : "Salvar chave"}</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Modelo</CardTitle>
          <CardDescription>
            Cada agente escolhe o modelo na versão dele. O padrão é <span className="font-mono">{DEFAULT_AI_MODEL}</span> (Claude Sonnet 5.5): bom
            equilíbrio entre qualidade e custo para atendimento. O gasto do mês e o teto ficam em{" "}
            <Link className="text-primary underline-offset-4 hover:underline" href="/ia/uso">
              Uso e orçamento
            </Link>
            .
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
