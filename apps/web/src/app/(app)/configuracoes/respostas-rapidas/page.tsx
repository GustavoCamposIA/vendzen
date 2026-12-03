import { PlusIcon } from "lucide-react";
import { QUICK_REPLY_VARIABLES } from "@leadify/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/crm/ui";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, TextareaField } from "@/components/form";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { listQuickReplies, type QuickReplyRow } from "@/server/services/quick-replies";
import { listSectors } from "@/server/services/sectors";
import { createQuickReplyAction, deleteQuickReplyAction, updateQuickReplyAction } from "./actions";

export const metadata = { title: "Respostas rápidas" };

function QuickReplyFields({ sectors, initial }: { sectors: { id: string; name: string }[]; initial?: QuickReplyRow }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field
          label="Atalho"
          name="shortcut"
          required
          maxLength={33}
          defaultValue={initial?.shortcut}
          placeholder="preco"
          hint="Digitado depois da barra: /preco"
          autoCapitalize="none"
          spellCheck={false}
        />
        <Field label="Título" name="title" required maxLength={80} defaultValue={initial?.title} placeholder="Tabela de preços" />
      </div>
      <TextareaField
        label="Texto"
        name="body"
        required
        rows={6}
        maxLength={4096}
        defaultValue={initial?.body}
        hint={`Variáveis: ${QUICK_REPLY_VARIABLES.join(" ")}`}
      />
      <SelectField
        label="Quem vê"
        name="sector_id"
        defaultValue={initial?.sector_id ?? ""}
        placeholder="Toda a organização"
        options={sectors.map((s) => ({ value: s.id, label: `Só o setor ${s.name}` }))}
      />
    </>
  );
}

export default async function QuickRepliesPage() {
  const { ctx } = await requireOrg("quick_replies.manage");
  const [replies, sectors] = await Promise.all([listQuickReplies(ctx), listSectors(ctx)]);
  const sectorOptions = sectors.map((s) => ({ id: s.id, name: s.name }));

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Respostas rápidas"
        description="Textos prontos para o atendimento: no campo de mensagem, digite / e o atalho. As variáveis são trocadas pelo nome do contato, do atendente e da organização."
        actions={
          <FormDialog
            action={createQuickReplyAction}
            title="Nova resposta rápida"
            trigger={
              <>
                <PlusIcon /> Nova resposta
              </>
            }
            triggerSize="sm"
            submitLabel="Criar"
            wide
          >
            <QuickReplyFields sectors={sectorOptions} />
          </FormDialog>
        }
      />
      {replies.length === 0 ? (
        <EmptyState title="Nenhuma resposta rápida">Crie a primeira com “Nova resposta”.</EmptyState>
      ) : (
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Atalho</TableHead>
                  <TableHead>Título e texto</TableHead>
                  <TableHead>Quem vê</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {replies.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono text-sm">/{r.shortcut}</TableCell>
                    <TableCell className="max-w-md">
                      <span className="font-medium">{r.title}</span>
                      <span className="text-muted-foreground line-clamp-2 block text-xs whitespace-pre-wrap">{r.body}</span>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{r.sector_name ? `Setor ${r.sector_name}` : "Todos"}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <FormDialog
                          action={updateQuickReplyAction}
                          title={`Editar /${r.shortcut}`}
                          trigger="Editar"
                          triggerVariant="outline"
                          triggerSize="sm"
                          wide
                        >
                          <input type="hidden" name="id" value={r.id} />
                          <QuickReplyFields sectors={sectorOptions} initial={r} />
                        </FormDialog>
                        <ActionForm action={deleteQuickReplyAction} toastErrors>
                          <input type="hidden" name="id" value={r.id} />
                          <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message={`Excluir a resposta /${r.shortcut}?`}>
                            Excluir
                          </ConfirmSubmit>
                        </ActionForm>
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
