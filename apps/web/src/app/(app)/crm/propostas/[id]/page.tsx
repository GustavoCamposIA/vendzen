import Link from "next/link";
import { DownloadIcon, PencilIcon, SendIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { PROPOSAL_STATUS_BADGE, PROPOSAL_STATUS_LABELS, can, formatDateBr, formatMoney, proposalActions } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { CopyText } from "@/components/copy-text";
import { ActionForm, ConfirmSubmit, Field, FormDialog, SelectField, SubmitButton, TextareaField } from "@/components/form";
import { TableCard } from "@/components/surfaces";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireOrg } from "@/server/session";
import { getProposal, listCatalog } from "@/server/services/proposals";
import { centsToInput } from "../../catalogo/catalog-fields";
import {
  addProposalItemAction,
  deleteProposalAction,
  removeProposalItemAction,
  sendProposalAction,
  setProposalStatusAction,
  updateProposalAction,
  updateProposalItemAction,
} from "../actions";

export const metadata = { title: "Proposta" };

export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("leads.read");
  const { id } = await params;
  const p = await getProposal(ctx, id);
  const write = can(ctx.role, "proposals.write");
  const actions = proposalActions(p.status);
  const editable = write && actions.edit;
  const catalog = editable ? await listCatalog(ctx, { activeOnly: true }) : [];
  const money = (cents: number) => formatMoney({ amountCents: cents, currency: p.currency });

  return (
    <div className="grid gap-6">
      <PageHeader
        title={`Proposta #${p.number}`}
        description={
          <>
            {p.title} · para{" "}
            <Link href={`/crm/contatos/${p.contact_id}`} className="underline">
              {p.contact_name}
            </Link>
            {p.lead_id && p.lead_title ? (
              <>
                {" "}
                · lead{" "}
                <Link href={`/crm/leads/${p.lead_id}`} className="underline">
                  {p.lead_title}
                </Link>
              </>
            ) : null}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={PROPOSAL_STATUS_BADGE[p.shown_status]}>{PROPOSAL_STATUS_LABELS[p.shown_status]}</Badge>
            <Button asChild size="sm" variant="outline">
              <a href={`/crm/propostas/${p.id}/pdf`} download>
                <DownloadIcon /> Baixar PDF
              </a>
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="grid content-start gap-6">
          <TableCard>
            <Table aria-label="Itens da proposta">
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Qtd.</TableHead>
                  <TableHead className="text-right">Unitário</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  {editable ? (
                    <TableHead>
                      <span className="sr-only">Ações</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={editable ? 5 : 4} className="text-muted-foreground py-6 text-center">
                      Nenhum item ainda. Adicione do catálogo ou escreva um item avulso.
                    </TableCell>
                  </TableRow>
                ) : (
                  p.items.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell className="whitespace-normal">{i.description}</TableCell>
                      <TableCell className="text-right tabular-nums">{i.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(i.unit_price_cents)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(i.total_cents)}</TableCell>
                      {editable ? (
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <FormDialog
                              action={updateProposalItemAction}
                              title="Editar item"
                              trigger={
                                <>
                                  <PencilIcon /> <span className="sr-only">Editar {i.description}</span>
                                </>
                              }
                              triggerVariant="ghost"
                              triggerSize="sm"
                            >
                              <input type="hidden" name="id" value={p.id} />
                              <input type="hidden" name="item_id" value={i.id} />
                              <Field id={`it-desc-${i.id}`} label="Descrição" name="description" defaultValue={i.description} maxLength={300} />
                              <div className="grid grid-cols-2 gap-3">
                                <Field id={`it-qty-${i.id}`} label="Quantidade" name="quantity" type="number" min={1} defaultValue={i.quantity} />
                                <Field id={`it-price-${i.id}`} label="Preço unitário (R$)" name="unit_price" inputMode="decimal" defaultValue={centsToInput(i.unit_price_cents)} />
                              </div>
                            </FormDialog>
                            <ActionForm action={removeProposalItemAction} toastErrors>
                              <input type="hidden" name="id" value={p.id} />
                              <input type="hidden" name="item_id" value={i.id} />
                              <Button type="submit" size="sm" variant="ghost" aria-label={`Remover ${i.description}`}>
                                <Trash2Icon />
                              </Button>
                            </ActionForm>
                          </div>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  ))
                )}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3} className="text-right">
                    Subtotal
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{money(p.subtotal_cents)}</TableCell>
                  {editable ? <TableCell /> : null}
                </TableRow>
                {p.discount_cents > 0 ? (
                  <TableRow>
                    <TableCell colSpan={3} className="text-right">
                      Desconto
                    </TableCell>
                    <TableCell className="text-right tabular-nums">- {money(p.discount_cents)}</TableCell>
                    {editable ? <TableCell /> : null}
                  </TableRow>
                ) : null}
                <TableRow>
                  <TableCell colSpan={3} className="text-right font-semibold">
                    Total
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{money(p.total_cents)}</TableCell>
                  {editable ? <TableCell /> : null}
                </TableRow>
              </TableFooter>
            </Table>
          </TableCard>

          {editable ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Do catálogo</CardTitle>
                </CardHeader>
                <CardContent>
                  {catalog.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      Catálogo vazio.{" "}
                      <Link href="/crm/catalogo" className="underline">
                        Cadastre os itens
                      </Link>
                      .
                    </p>
                  ) : (
                    <ActionForm action={addProposalItemAction} toastErrors resetOnSuccess className="grid gap-3">
                      <input type="hidden" name="id" value={p.id} />
                      <SelectField
                        id="add-catalog"
                        label="Item"
                        name="catalog_item_id"
                        options={catalog.map((c) => ({ value: c.id, label: `${c.name} · ${formatMoney({ amountCents: c.price_cents, currency: c.currency })}` }))}
                      />
                      <Field id="add-catalog-qty" label="Quantidade" name="quantity" type="number" min={1} defaultValue={1} />
                      <SubmitButton size="sm" className="justify-self-start">
                        Adicionar
                      </SubmitButton>
                    </ActionForm>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Item avulso</CardTitle>
                </CardHeader>
                <CardContent>
                  <ActionForm action={addProposalItemAction} toastErrors resetOnSuccess className="grid gap-3">
                    <input type="hidden" name="id" value={p.id} />
                    <Field id="add-free-desc" label="Descrição" name="description" maxLength={300} placeholder="Ex.: Taxa de instalação" />
                    <div className="grid grid-cols-2 gap-3">
                      <Field id="add-free-qty" label="Quantidade" name="quantity" type="number" min={1} defaultValue={1} />
                      <Field id="add-free-price" label="Preço unitário (R$)" name="unit_price" inputMode="decimal" placeholder="150,00" />
                    </div>
                    <SubmitButton size="sm" className="justify-self-start">
                      Adicionar item avulso
                    </SubmitButton>
                  </ActionForm>
                </CardContent>
              </Card>
            </div>
          ) : p.notes ? (
            <Card>
              <CardHeader>
                <CardTitle>Observações</CardTitle>
              </CardHeader>
              <CardContent className="text-sm whitespace-pre-wrap">{p.notes}</CardContent>
            </Card>
          ) : null}
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Enviar</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <div className="text-muted-foreground grid gap-1">
                <div>Validade: {p.valid_until ? formatDateBr(p.valid_until) : "sem prazo"}</div>
                {p.sent_at ? <div>Enviada em {new Date(p.sent_at).toLocaleString("pt-BR")}</div> : null}
                {p.viewed_at ? <div>O cliente abriu em {new Date(p.viewed_at).toLocaleString("pt-BR")}</div> : null}
                {p.decided_at ? <div>Decidida em {new Date(p.decided_at).toLocaleString("pt-BR")}</div> : null}
                {p.decision_note ? <div>Comentário: “{p.decision_note}”</div> : null}
                {p.author_name ? <div>Criada por {p.author_name}</div> : null}
              </div>
              {write && actions.send && p.shown_status !== "expirada" ? (
                <ActionForm action={sendProposalAction} toastErrors>
                  <input type="hidden" name="id" value={p.id} />
                  <SubmitButton size="sm" disabled={p.items.length === 0}>
                    <SendIcon /> {p.status === "rascunho" ? "Enviar pelo WhatsApp" : "Reenviar pelo WhatsApp"}
                  </SubmitButton>
                </ActionForm>
              ) : null}
              {p.status !== "rascunho" ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-muted-foreground">Link do cliente</span>
                  <CopyText text={p.publicUrl} label="Copiar o link da proposta para o cliente" />
                  <Button asChild size="sm" variant="ghost">
                    <a href={p.publicUrl} target="_blank" rel="noreferrer">
                      Ver como o cliente
                    </a>
                  </Button>
                </div>
              ) : (
                <p className="text-muted-foreground text-xs">O cliente recebe o PDF e um link para ver e aceitar ou recusar.</p>
              )}
              {write && actions.decide ? (
                <div className="flex flex-wrap gap-2 border-t pt-3">
                  <ActionForm action={setProposalStatusAction} toastErrors>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="status" value="aceita" />
                    <Button type="submit" size="sm" variant="outline">
                      Marcar aceita
                    </Button>
                  </ActionForm>
                  <ActionForm action={setProposalStatusAction} toastErrors>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="status" value="recusada" />
                    <Button type="submit" size="sm" variant="outline">
                      Marcar recusada
                    </Button>
                  </ActionForm>
                </div>
              ) : null}
              {write && actions.reopen ? (
                <ActionForm action={setProposalStatusAction} toastErrors>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="status" value="rascunho" />
                  <ConfirmSubmit size="sm" variant="ghost" message="Voltar para rascunho? O link do cliente deixa de valer até você enviar de novo.">
                    <Undo2Icon /> Voltar para rascunho
                  </ConfirmSubmit>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          {editable ? (
            <Card>
              <CardHeader>
                <CardTitle>Dados da proposta</CardTitle>
              </CardHeader>
              <CardContent>
                <ActionForm action={updateProposalAction} toastErrors className="grid gap-3">
                  <input type="hidden" name="id" value={p.id} />
                  <Field id="pr-title" label="Título" name="title" defaultValue={p.title} maxLength={160} />
                  <Field id="pr-valid" label="Válida até" name="valid_until" type="date" defaultValue={p.valid_until ?? ""} />
                  <Field id="pr-discount" label="Desconto (R$)" name="discount" inputMode="decimal" defaultValue={p.discount_cents ? centsToInput(p.discount_cents) : ""} placeholder="0,00" />
                  <TextareaField id="pr-notes" label="Observações" name="notes" defaultValue={p.notes} maxLength={2000} rows={4} hint="Condições de pagamento, prazos… Vão no PDF." />
                  <SubmitButton size="sm" className="justify-self-start">
                    Salvar
                  </SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          ) : null}

          {write && actions.delete ? (
            <ActionForm action={deleteProposalAction} toastErrors>
              <input type="hidden" name="id" value={p.id} />
              <ConfirmSubmit size="sm" variant="ghost" className="text-destructive" message="Apagar este rascunho de proposta?">
                <Trash2Icon /> Apagar rascunho
              </ConfirmSubmit>
            </ActionForm>
          ) : null}
        </div>
      </div>
    </div>
  );
}
