import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { KNOWLEDGE_KIND_LABELS, KNOWLEDGE_STATUS_LABELS, can } from "@leadify/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { KnowledgeSearchBox, NewSourceFields } from "@/components/ai/knowledge-ui";
import { EmptyState } from "@/components/crm/ui";
import { FormDialog } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { listCredentials } from "@/server/services/ai";
import { orgPrefs } from "@/server/services/crm-common";
import { listSources, type KnowledgeSourceRow } from "@/server/services/knowledge";
import { createSourceAction } from "./actions";

export const metadata = { title: "Base de conhecimento" };

function statusVariant(status: KnowledgeSourceRow["status"]) {
  return status === "pronta" ? "default" : status === "falhou" ? "destructive" : "secondary";
}

export default async function KnowledgePage() {
  const { ctx } = await requireOrg("ai.knowledge");
  const [sources, prefs, credentials] = await Promise.all([
    listSources(ctx),
    orgPrefs(ctx),
    can(ctx.role, "ai.credentials") ? listCredentials(ctx) : Promise.resolve(null),
  ]);
  const hasEmbedding = credentials ? credentials.some((c) => c.purposes.includes("embedding")) : null;

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["knowledge"]} />
      <PageHeader
        title="Base de conhecimento"
        description="O que o agente de IA pode consultar para responder: textos, arquivos, páginas do seu site e perguntas frequentes. A cada mensagem, os trechos mais relevantes vão junto para o agente; ele não inventa o que não está aqui."
        actions={
          <FormDialog
            action={createSourceAction}
            title="Nova fonte"
            description="Depois de salva, a fonte é lida e dividida em trechos em alguns segundos. Ligue-a a um agente na aba Conhecimento dele."
            trigger={
              <>
                <PlusIcon /> Nova fonte
              </>
            }
            triggerSize="sm"
            submitLabel="Salvar e abrir"
            wide
          >
            <NewSourceFields />
          </FormDialog>
        }
      />

      {hasEmbedding === false ? (
        <Alert>
          <AlertTitle>Busca só por palavras</AlertTitle>
          <AlertDescription>
            <span>
              Sem chave da OpenAI, a busca acha os trechos pelas palavras da pergunta. Com a chave, ela também entende sinônimos e frases diferentes
              (&quot;tem onde parar o carro?&quot; acha &quot;estacionamento&quot;). Cadastre em{" "}
              <Link href="/configuracoes/ia" className="text-primary underline-offset-4 hover:underline">
                Configurações → IA
              </Link>
              .
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="p-0">
          {sources.length === 0 ? (
            <div className="p-4">
              <EmptyState title="Nenhuma fonte ainda">Comece pelas perguntas que os clientes mais fazem (FAQ) ou cole sua tabela de preços.</EmptyState>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fonte</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead className="text-right">Trechos</TableHead>
                  <TableHead>Atualizada</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sources.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="max-w-80">
                      <Link href={`/ia/conhecimento/${s.id}`} className="font-medium hover:underline">
                        {s.title}
                      </Link>
                      {s.url ? <p className="text-muted-foreground truncate text-xs">{s.url}</p> : null}
                      {s.file_name ? <p className="text-muted-foreground truncate text-xs">{s.file_name}</p> : null}
                      {s.error ? <p className={`truncate text-xs ${s.status === "falhou" ? "text-destructive" : "text-muted-foreground"}`}>{s.error}</p> : null}
                    </TableCell>
                    <TableCell>
                      {KNOWLEDGE_KIND_LABELS[s.kind]}
                      {s.kind === "faq" ? <span className="text-muted-foreground text-xs"> · {Number(s.faq_count ?? 0)} perguntas</span> : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(s.status)}>{KNOWLEDGE_STATUS_LABELS[s.status]}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{s.chunk_count}</TableCell>
                    <TableCell className="text-muted-foreground text-xs">{formatDateTime(s.indexed_at ?? s.updated_at, prefs.timezone)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {sources.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Testar busca</CardTitle>
            <CardDescription>Escreva como um cliente escreveria e veja quais trechos o agente receberia (em todas as fontes).</CardDescription>
          </CardHeader>
          <CardContent>
            <KnowledgeSearchBox />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
