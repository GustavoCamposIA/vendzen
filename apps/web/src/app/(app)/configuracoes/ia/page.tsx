import Link from "next/link";
import { AI_CREDENTIAL_STATUS_LABELS, AI_PROVIDER_LABELS, DEFAULT_AI_MODEL } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { AutoRefresh } from "@/components/auto-refresh";
import { ActionForm, ConfirmSubmit, Field, SelectField, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listCredentials } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { deleteCredentialAction, saveCredentialAction, selectCredentialAction } from "./actions";

export const metadata = { title: "IA: chave e modelo" };

const PROVIDER_OPTIONS = [
  { value: "anthropic", label: "Anthropic (direto): chave sk-ant-… de platform.claude.com" },
  { value: "aisa", label: "AIsa (Claude via AIsa): chave sk-aisa-… de aisa.one" },
  { value: "openai", label: "OpenAI (busca na base e áudio): chave sk-… de platform.openai.com" },
] as const;

const PURPOSE_LABELS: Record<string, string> = {
  conversa: "Conversa",
  embedding: "Busca na base",
  transcricao: "Áudio",
  leitura_midia: "Leitura de mídia",
};

export default async function AiProviderPage() {
  const { ctx } = await requireOrg("ai.credentials");
  const [credentials, prefs] = await Promise.all([listCredentials(ctx), orgPrefs(ctx)]);
  const inUse = credentials.find((c) => c.purposes.includes("conversa")) ?? null;
  const openai = credentials.find((c) => c.provider === "openai" && c.in_use) ?? null;
  const checking = credentials.some((c) => c.status === "unchecked");

  return (
    <div className="grid max-w-3xl gap-6">
      {checking ? <AutoRefresh ms={2000} /> : null}
      <PageHeader
        title="IA: chave e modelo"
        description="O agente de IA usa a conta da sua empresa: a cobrança dos tokens vem direto para você, na Anthropic ou no AIsa. A chave fica cifrada e ninguém, nem a equipe do Vendzen, consegue lê-la depois de salva."
      />

      <Card>
        <CardHeader>
          <CardTitle>Chaves</CardTitle>
          <CardDescription>
            A conversa usa uma chave da Anthropic ou do AIsa por vez. A chave da OpenAI é opcional: liga a busca por significado na base de
            conhecimento e a transcrição dos áudios dos clientes. Sem chave de conversa válida e com crédito, a IA não responde e as conversas
            ficam com a equipe.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {credentials.length === 0 ? <p className="text-muted-foreground text-sm">Nenhuma chave cadastrada.</p> : null}
          {credentials.map((c) => {
            const variant = c.status === "valid" ? "default" : c.status === "invalid" ? "destructive" : "secondary";
            return (
              <div key={c.id} className={`flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm ${c.in_use ? "border-primary" : ""}`}>
                <span className="font-medium">{c.name}</span>
                <span className="text-muted-foreground font-mono">••••{c.key_last4}</span>
                <Badge variant={variant}>{AI_CREDENTIAL_STATUS_LABELS[c.status]}</Badge>
                {c.purposes.map((p) => (
                  <Badge key={p} variant="outline">
                    Em uso: {PURPOSE_LABELS[p] ?? p}
                  </Badge>
                ))}
                <span className="text-muted-foreground text-xs">{AI_PROVIDER_LABELS[c.provider]}</span>
                {c.checked_at ? (
                  <span className="text-muted-foreground text-xs">verificada em {formatDateTime(c.checked_at, prefs.timezone)}</span>
                ) : null}
                <div className="ml-auto flex gap-1">
                  {!c.in_use ? (
                    <ActionForm action={selectCredentialAction} toastErrors>
                      <input type="hidden" name="id" value={c.id} />
                      <Button type="submit" size="sm" variant="outline">
                        Usar esta
                      </Button>
                    </ActionForm>
                  ) : null}
                  <ActionForm action={deleteCredentialAction} toastErrors>
                    <input type="hidden" name="id" value={c.id} />
                    <ConfirmSubmit
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      message={
                        c.purposes.includes("conversa")
                          ? "Remover a chave em uso? A IA para de responder na hora."
                          : c.in_use
                            ? "Remover a chave da OpenAI? A base passa a buscar só por texto e os áudios deixam de ser transcritos."
                            : "Remover esta chave?"
                      }
                    >
                      Remover
                    </ConfirmSubmit>
                  </ActionForm>
                </div>
                {c.status === "invalid" && c.status_detail ? <p className="text-destructive w-full text-xs">{c.status_detail}</p> : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{inUse ? "Adicionar ou trocar chave" : "Cadastrar chave"}</CardTitle>
          <CardDescription>
            A chave salva passa a ser usada na hora. Ao salvar, o Vendzen confere se ela é aceita e se a conta tem crédito (uma chamada mínima, de
            frações de centavo). Cada provedor guarda uma chave: salvar de novo no mesmo provedor substitui a anterior.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveCredentialAction} resetOnSuccess className="grid gap-4">
            <SelectField
              label="Provedor"
              name="provider"
              defaultValue={inUse?.provider === "aisa" ? "aisa" : "anthropic"}
              options={PROVIDER_OPTIONS}
              hint="O AIsa é um intermediário: as conversas passam por ele antes de chegar ao Claude. O custo em Uso e orçamento é estimado com os preços da Anthropic; o valor real fica no painel do AIsa."
            />
            <Field
              label="Chave de API"
              name="api_key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder="sk-ant-…, sk-aisa-… ou sk-…"
              hint="Depois de salva, só os 4 últimos caracteres ficam visíveis."
            />
            <Field label="Nome (para você reconhecer)" name="name" maxLength={80} defaultValue="Chave principal" />
            <div>
              <SubmitButton>Salvar e usar</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Base de conhecimento e áudio</CardTitle>
          <CardDescription>
            {openai
              ? "Busca por significado (text-embedding-3-small, US$ 0,02 por milhão de tokens) e transcrição de áudio (gpt-transcribe, US$ 0,0045 por minuto) ligadas pela chave da OpenAI. "
              : "Sem chave da OpenAI, a base de conhecimento busca só por palavras e os áudios dos clientes não são transcritos (o agente só vê que chegou um áudio). "}
            Imagens e PDFs dos clientes são lidos pela chave de conversa (Claude Haiku 5.5). Tudo entra no orçamento do mês. As fontes ficam em{" "}
            <Link className="text-primary underline-offset-4 hover:underline" href="/ia/conhecimento">
              Base de conhecimento
            </Link>
            .
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Modelo</CardTitle>
          <CardDescription>
            Cada agente escolhe o modelo na versão dele (os mesmos nos dois provedores). O padrão é <span className="font-mono">{DEFAULT_AI_MODEL}</span>{" "}
            (Claude Sonnet 5.5): bom equilíbrio entre qualidade e custo para atendimento. O gasto do mês e o teto ficam em{" "}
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
