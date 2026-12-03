import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { KNOWLEDGE_KIND_LABELS, KNOWLEDGE_STATUS_LABELS, isAppError, uuidSchema } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { FaqEditor, KnowledgeSearchBox } from "@/components/ai/knowledge-ui";
import { ActionForm, ConfirmSubmit, Field, SubmitButton, TextareaField } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { getSource } from "@/server/services/knowledge";
import { deleteSourceAction, reindexSourceAction, updateSourceAction } from "../actions";

export const metadata = { title: "Fonte da base de conhecimento" };

function formatBytes(n: number | string | null) {
  const b = Number(n ?? 0);
  return b > 1024 * 1024 ? `${(b / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB` : `${Math.ceil(b / 1024)} KB`;
}

export default async function KnowledgeSourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("ai.knowledge");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const detail = await getSource(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const prefs = await orgPrefs(ctx);
  const { source, faq, chunks, agents } = detail;
  const busy = source.status === "pendente" || source.status === "indexando";
  const statusVariant = source.status === "pronta" ? "default" : source.status === "falhou" ? "destructive" : "secondary";

  return (
    <div className="grid max-w-4xl gap-6">
      <RealtimeRefresh kinds={["knowledge"]} />
      <Link href="/ia/conhecimento" className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline">
        <ArrowLeftIcon className="size-4" /> Base de conhecimento
      </Link>
      <PageHeader
        title={source.title}
        description={`${KNOWLEDGE_KIND_LABELS[source.kind]} · ${source.chunk_count} trecho(s)${source.indexed_at ? ` · lida em ${formatDateTime(source.indexed_at, prefs.timezone)}` : ""}${source.embedding_model ? " · busca por significado" : " · busca por palavras"}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge variant={statusVariant}>{KNOWLEDGE_STATUS_LABELS[source.status]}</Badge>
            <ActionForm action={reindexSourceAction} toastErrors>
              <input type="hidden" name="id" value={source.id} />
              <Button type="submit" size="sm" variant="outline" disabled={busy}>
                Ler de novo
              </Button>
            </ActionForm>
            <ActionForm action={deleteSourceAction} toastErrors>
              <input type="hidden" name="id" value={source.id} />
              <ConfirmSubmit
                size="sm"
                variant="ghost"
                className="text-destructive"
                message={
                  agents.length
                    ? `Apagar esta fonte? ${agents.map((a) => a.name).join(", ")} deixa(m) de consultá-la na hora.`
                    : "Apagar esta fonte e os trechos dela?"
                }
              >
                Apagar
              </ConfirmSubmit>
            </ActionForm>
          </div>
        }
      />

      {source.error ? (
        <p className={`rounded-lg border p-3 text-sm ${source.status === "falhou" ? "border-destructive text-destructive" : "text-muted-foreground"}`} role="status">
          {source.error}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Conteúdo</CardTitle>
          <CardDescription>
            {agents.length ? `Usada por: ${agents.map((a) => a.name).join(", ")}.` : "Nenhum agente no ar usa esta fonte ainda (escolha na aba Conhecimento do agente)."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={updateSourceAction} className="grid gap-4">
            <input type="hidden" name="id" value={source.id} />
            <input type="hidden" name="kind" value={source.kind} />
            <Field label="Título" name="title" defaultValue={source.title} maxLength={160} required />
            {source.kind === "texto" ? <TextareaField label="Texto" name="body" rows={14} maxLength={200000} defaultValue={source.body ?? ""} required /> : null}
            {source.kind === "url" ? <Field label="Endereço da página" name="url" type="url" defaultValue={source.url ?? ""} required /> : null}
            {source.kind === "arquivo" ? (
              <p className="text-muted-foreground text-sm">
                Arquivo: {source.file_name} ({formatBytes(source.file_size)}). Para trocar o arquivo, apague esta fonte e envie o novo.
              </p>
            ) : null}
            {source.kind === "faq" ? <FaqEditor initial={faq.map((f) => ({ question: f.question, answer: f.answer }))} /> : null}
            <div>
              <SubmitButton>Salvar</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      {source.chunk_count > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Testar busca nesta fonte</CardTitle>
          </CardHeader>
          <CardContent>
            <KnowledgeSearchBox sourceIds={[source.id]} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Trechos ({source.chunk_count})</CardTitle>
          <CardDescription>
            Como o texto foi dividido para a busca{source.chunk_count > chunks.length ? ` (mostrando os ${chunks.length} primeiros)` : ""}. O agente recebe até 5
            trechos por mensagem.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          {chunks.length === 0 ? <p className="text-muted-foreground text-sm">{busy ? "Lendo a fonte…" : "Nenhum trecho."}</p> : null}
          {chunks.map((c) => (
            <details key={c.id} className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer">
                <span className="font-medium">Trecho {c.ord + 1}</span>
                <span className="text-muted-foreground text-xs">
                  {" "}
                  · ~{c.tokens} tokens{c.has_embedding ? " · com vetor" : ""} · {c.content.slice(0, 90)}
                  {c.content.length > 90 ? "…" : ""}
                </span>
              </summary>
              <p className="mt-2 whitespace-pre-wrap">{c.content}</p>
            </details>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
