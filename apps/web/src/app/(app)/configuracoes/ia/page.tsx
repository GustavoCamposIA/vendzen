import Link from "next/link";
import { AI_CREDENTIAL_STATUS_LABELS, AI_PRESET_IDS, presetOf, providerLabelOf, type AiPresetId } from "@vendzen/core";
import { ProviderFields } from "@/components/ai/provider-fields";
import { PageHeader } from "@/components/app-shell/page-header";
import { AutoRefresh } from "@/components/auto-refresh";
import { ActionForm, ConfirmSubmit, Field, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listCredentials } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { deleteCredentialAction, saveCredentialAction, selectCredentialAction, setSentimentAction } from "./actions";
import { sentimentEnabled } from "@/server/services/radar";

export const metadata = { title: "IA: chave e modelo" };

const PURPOSE_LABELS: Record<string, string> = {
  conversa: "Conversa",
  embedding: "Busca na base",
  transcricao: "Áudio",
  leitura_midia: "Leitura de mídia",
};

export default async function AiProviderPage() {
  const { ctx } = await requireOrg("ai.credentials");
  const [credentials, prefs, sentimentOn] = await Promise.all([listCredentials(ctx), orgPrefs(ctx), sentimentEnabled(ctx)]);
  const inUse = credentials.find((c) => c.purposes.includes("conversa")) ?? null;
  const openai = credentials.find((c) => c.provider === "openai" && c.in_use) ?? null;
  const checking = credentials.some((c) => c.status === "unchecked");
  const inUsePreset = inUse ? presetOf(inUse) : null;
  const defaultPreset: AiPresetId =
    inUse?.provider === "custom" ? (AI_PRESET_IDS as readonly string[]).includes(inUse.preset ?? "") ? (inUse.preset as AiPresetId) : inUse.api_protocol === "anthropic" ? "custom_anthropic" : "custom_openai"
    : inUse && inUse.provider !== "fake" ? inUse.provider : "anthropic";

  return (
    <div className="grid max-w-3xl gap-6">
      {checking ? <AutoRefresh ms={2000} /> : null}
      <PageHeader
        title="IA: chave e modelo"
        description="O agente de IA usa a conta da sua empresa: a cobrança dos tokens vem direto para você, no provedor que escolher (Anthropic, OpenAI, Google Gemini ou outro compatível). A chave fica cifrada e ninguém, nem a equipe do Vendzen, consegue lê-la depois de salva."
      />

      <Card>
        <CardHeader>
          <CardTitle>Chaves</CardTitle>
          <CardDescription>
            A conversa usa uma chave por vez, de qualquer provedor. A chave da OpenAI também liga a busca por significado na base de
            conhecimento e a transcrição dos áudios dos clientes (dá para usar a OpenAI só para isso e outra chave na conversa). Sem chave de
            conversa válida e com crédito, a IA não responde e as conversas ficam com a equipe.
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
                <span className="text-muted-foreground text-xs">{providerLabelOf(c)}</span>
                {c.provider === "custom" ? <span className="text-muted-foreground text-xs">gasto não medido</span> : null}
                {c.checked_at ? (
                  <span className="text-muted-foreground text-xs">verificada em {formatDateTime(c.checked_at, prefs.timezone)}</span>
                ) : null}
                <div className="ml-auto flex gap-1">
                  {!c.purposes.includes("conversa") ? (
                    <ActionForm action={selectCredentialAction} toastErrors>
                      <input type="hidden" name="id" value={c.id} />
                      <Button type="submit" size="sm" variant="outline">
                        {c.in_use ? "Usar na conversa" : "Usar esta"}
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
                          : c.in_use && c.provider === "openai"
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
            A chave salva passa a ser usada na hora. Ao salvar, o Vendzen confere se ela é aceita e, nos provedores prontos, se a conta tem
            crédito (uma chamada mínima, de frações de centavo). Cada provedor guarda uma chave: salvar de novo no mesmo provedor (ou no mesmo
            endereço) substitui a anterior. Com intermediário ou personalizado, as conversas passam por mais uma empresa: confira se isso está
            de acordo com a sua política de privacidade (LGPD).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveCredentialAction} resetOnSuccess className="grid gap-4">
            <ProviderFields defaultPreset={defaultPreset} />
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
            Imagens e PDFs dos clientes são lidos pela chave de conversa, com o modelo mais barato do provedor
            {inUsePreset?.mediaModel ? <> (<span className="font-mono">{inUsePreset.mediaModel}</span>)</> : " (no personalizado, o modelo do agente)"}. Tudo
            entra no orçamento do mês, menos o gasto de intermediário ou personalizado. As fontes ficam em{" "}
            <Link className="text-primary underline underline-offset-4" href="/ia/conhecimento">
              Base de conhecimento
            </Link>
            .
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Leitura de sentimento</CardTitle>
          <CardDescription>
            {sentimentOn ? "Ligada. " : "Desligada. "}
            Dez minutos depois da última mensagem do cliente, a IA lê a conversa e marca o tom (positivo, neutro, negativo ou irritado). Conversas
            com tom negativo aparecem no{" "}
            <Link className="text-primary underline underline-offset-4" href="/atendimento/radar">
              Radar
            </Link>
            . Cada leitura é uma chamada curta pela chave de conversa, com o modelo mais barato do provedor, e entra no orçamento do mês.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={setSentimentAction} toastErrors>
            <input type="hidden" name="enabled" value={sentimentOn ? "false" : "true"} />
            <SubmitButton size="sm" variant={sentimentOn ? "outline" : "default"} disabled={!inUse && !sentimentOn}>
              {sentimentOn ? "Desligar leitura de sentimento" : "Ligar leitura de sentimento"}
            </SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Modelo</CardTitle>
          <CardDescription>
            Cada agente escolhe o modelo na versão dele, entre os do provedor da chave de conversa (ou outro, digitando o nome).
            {inUsePreset?.defaultModel ? (
              <>
                {" "}O recomendado é <span className="font-mono">{inUsePreset.defaultModel}</span>
              </>
            ) : null}
            {inUsePreset?.defaultModel ? ": bom equilíbrio entre qualidade e custo para atendimento." : null} O gasto do mês e o teto ficam em{" "}
            <Link className="text-primary underline underline-offset-4" href="/ia/uso">
              Uso e orçamento
            </Link>
            .
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
