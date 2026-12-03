import { PencilIcon, Trash2Icon } from "lucide-react";
import { COLORS, COLOR_LABELS, CUSTOM_FIELD_ENTITY_LABELS, CUSTOM_FIELD_TYPE_LABELS, CUSTOM_FIELD_TYPES } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, SubmitButton, TextareaField } from "@/components/form";
import { colorOf } from "@/components/crm/ui";
import { requireOrg } from "@/server/session";
import { listAllCustomFieldDefs, listTags } from "@/server/services/crm-settings";
import {
  archiveFieldAction,
  createFieldAction,
  createTagAction,
  deleteTagAction,
  updateFieldAction,
  updateTagAction,
} from "@/app/(app)/crm/actions";

export const metadata = { title: "Campos e etiquetas" };

const colorOptions = COLORS.map((c) => ({ value: c, label: COLOR_LABELS[c] }));

export default async function FieldsSettingsPage() {
  const { ctx } = await requireOrg("crm_settings.manage");
  const [tags, defs] = await Promise.all([listTags(ctx), listAllCustomFieldDefs(ctx)]);
  const entities = Object.entries(CUSTOM_FIELD_ENTITY_LABELS) as Array<[keyof typeof CUSTOM_FIELD_ENTITY_LABELS, string]>;

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Campos e etiquetas"
        description="Adapte o cadastro ao seu negócio: campos extras para contatos, leads e empresas, e etiquetas para organizar."
      />

      <Card>
        <CardHeader>
          <CardTitle>Campos personalizados</CardTitle>
          <CardDescription>A chave e o tipo não mudam depois de criados. Arquivar esconde o campo sem apagar os valores.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6">
          {entities.map(([entity, label]) => {
            const list = defs.filter((d) => d.entity === entity);
            return (
              <section key={entity} aria-labelledby={`h-${entity}`} className="grid gap-2">
                <h2 id={`h-${entity}`} className="text-sm font-semibold">
                  {label}
                </h2>
                {list.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Rótulo</TableHead>
                        <TableHead>Chave</TableHead>
                        <TableHead>Tipo</TableHead>
                        <TableHead className="w-32" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {list.map((d) => (
                        <TableRow key={d.id} className={d.archived_at ? "text-muted-foreground" : undefined}>
                          <TableCell>
                            {d.label}
                            {d.required ? <Badge variant="outline" className="ml-2">Obrigatório</Badge> : null}
                            {d.archived_at ? <Badge variant="secondary" className="ml-2">Arquivado</Badge> : null}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{d.key}</TableCell>
                          <TableCell>
                            {CUSTOM_FIELD_TYPE_LABELS[d.type]}
                            {d.options.length ? <span className="text-muted-foreground text-xs"> ({d.options.join(", ")})</span> : null}
                          </TableCell>
                          <TableCell className="text-right">
                            <span className="flex justify-end gap-1">
                              <FormDialog
                                action={updateFieldAction}
                                title={`Editar ${d.label}`}
                                trigger={
                                  <>
                                    <PencilIcon /> <span className="sr-only">Editar {d.label}</span>
                                  </>
                                }
                                triggerSize="icon-sm"
                                triggerVariant="ghost"
                              >
                                <input type="hidden" name="id" value={d.id} />
                                <Field label="Rótulo" name="label" defaultValue={d.label} required />
                                {d.type === "select" || d.type === "multiselect" ? (
                                  <TextareaField label="Opções (uma por linha)" name="options" defaultValue={d.options.join("\n")} rows={4} />
                                ) : null}
                                <label className="flex items-center gap-2 text-sm">
                                  <input type="checkbox" name="required" defaultChecked={d.required} className="size-4" /> Obrigatório
                                </label>
                              </FormDialog>
                              <form action={archiveFieldAction}>
                                <input type="hidden" name="id" value={d.id} />
                                <input type="hidden" name="archived" value={d.archived_at ? "false" : "true"} />
                                <Button type="submit" variant="ghost" size="sm" className="h-7">
                                  {d.archived_at ? "Reativar" : "Arquivar"}
                                </Button>
                              </form>
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-muted-foreground text-sm">Nenhum campo extra.</p>
                )}
              </section>
            );
          })}

          <ActionForm action={createFieldAction} resetOnSuccess className="grid max-w-2xl gap-3 rounded-lg border p-4">
            <h2 className="text-sm font-semibold">Novo campo</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <SelectField label="Para" name="entity" defaultValue="contact" options={entities.map(([value, label]) => ({ value, label }))} />
              <Field label="Rótulo" name="label" required placeholder="Ex.: Convênio" />
              <SelectField
                label="Tipo"
                name="type"
                defaultValue="text"
                options={CUSTOM_FIELD_TYPES.map((t) => ({ value: t, label: CUSTOM_FIELD_TYPE_LABELS[t] }))}
              />
            </div>
            <TextareaField label="Opções (para listas, uma por linha)" name="options" rows={3} />
            <Field label="Chave (opcional)" name="key" placeholder="gerada a partir do rótulo" hint="Usada na API e na importação: letras minúsculas, números e _." />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="required" className="size-4" /> Obrigatório
            </label>
            <div>
              <SubmitButton size="sm">Criar campo</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Etiquetas</CardTitle>
          <CardDescription>A equipe também cria etiquetas ao digitar. Renomear ou apagar aqui atualiza todos os registros.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {tags.length ? (
            <ul className="grid gap-1">
              {tags.map((t) => (
                <li key={t.id} className="flex items-center gap-2 text-sm">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${colorOf(t.color).soft}`}>{t.name}</span>
                  <span className="text-muted-foreground text-xs">
                    {t.contacts} {t.contacts === 1 ? "contato" : "contatos"}
                  </span>
                  <span className="ml-auto flex gap-1">
                    <FormDialog
                      action={updateTagAction}
                      title={`Editar ${t.name}`}
                      trigger={
                        <>
                          <PencilIcon /> <span className="sr-only">Editar {t.name}</span>
                        </>
                      }
                      triggerSize="icon-sm"
                      triggerVariant="ghost"
                    >
                      <input type="hidden" name="id" value={t.id} />
                      <Field label="Nome" name="name" defaultValue={t.name} required />
                      <SelectField label="Cor" name="color" defaultValue={t.color} options={colorOptions} />
                    </FormDialog>
                    <form action={deleteTagAction}>
                      <input type="hidden" name="id" value={t.id} />
                      <ConfirmSubmit
                        variant="ghost"
                        size="icon-sm"
                        message={`Apagar a etiqueta “${t.name}”? Ela sai de todos os contatos, leads e empresas.`}
                        aria-label={`Apagar ${t.name}`}
                      >
                        <Trash2Icon />
                      </ConfirmSubmit>
                    </form>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-sm">Nenhuma etiqueta ainda.</p>
          )}
          <ActionForm action={createTagAction} resetOnSuccess className="flex flex-wrap items-end gap-2">
            <Field label="Nova etiqueta" name="name" placeholder="vip" />
            <div className="w-36">
              <SelectField label="Cor" name="color" defaultValue="gray" options={colorOptions} />
            </div>
            <SubmitButton size="sm" variant="outline">
              Criar
            </SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
