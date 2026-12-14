import { CheckIcon, DownloadIcon, XIcon } from "lucide-react";
import { PROPOSAL_STATUS_LABELS, formatDateBr, formatMoney } from "@vendzen/core";
import { ActionForm, SubmitButton, TextareaField } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { brandName } from "@/server/services/branding";
import { publicProposal } from "@/server/services/proposals";
import { decideProposalAction } from "./actions";

/** Proposta para o cliente (Fase 14): sem login, vale pelo HMAC do link. Rascunho não aparece. */
export const dynamic = "force-dynamic";
export const metadata = { title: "Proposta", robots: { index: false } };

export default async function PublicProposalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { id } = await params;
  const { t } = await searchParams;
  const [p, brand] = await Promise.all([publicProposal(id, t ?? null), brandName()]);
  const money = (cents: number) => formatMoney({ amountCents: cents, currency: p?.currency ?? "BRL" });

  return (
    <main className="bg-muted/40 min-h-dvh px-4 py-8 sm:py-12">
      <div className="mx-auto grid max-w-3xl gap-6">
        {p ? (
          <>
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-muted-foreground text-sm font-medium">{p.org_name}</p>
                <h1 className="text-2xl font-semibold tracking-tight">
                  Proposta #{p.number} · {p.title}
                </h1>
                <p className="text-muted-foreground text-sm">
                  Para {p.contact_name}
                  {p.valid_until ? ` · válida até ${formatDateBr(p.valid_until)}` : ""}
                </p>
              </div>
              <Button asChild variant="outline" size="sm">
                <a href={`/proposta/${p.id}/pdf?t=${encodeURIComponent(t ?? "")}`}>
                  <DownloadIcon /> Baixar PDF
                </a>
              </Button>
            </header>

            <section className="bg-card overflow-x-auto rounded-xl shadow-card" aria-label="Itens">
              <table className="w-full text-sm">
                <thead className="text-muted-foreground border-b text-left">
                  <tr>
                    <th className="p-3 font-medium">Item</th>
                    <th className="p-3 text-right font-medium">Qtd.</th>
                    <th className="p-3 text-right font-medium">Unitário</th>
                    <th className="p-3 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {p.items.map((i) => (
                    <tr key={i.id} className="border-b last:border-0">
                      <td className="p-3">{i.description}</td>
                      <td className="p-3 text-right tabular-nums">{i.quantity}</td>
                      <td className="p-3 text-right tabular-nums">{money(i.unit_price_cents)}</td>
                      <td className="p-3 text-right tabular-nums">{money(i.total_cents)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t">
                  {p.discount_cents > 0 ? (
                    <>
                      <tr>
                        <td colSpan={3} className="p-3 text-right">
                          Subtotal
                        </td>
                        <td className="p-3 text-right tabular-nums">{money(p.subtotal_cents)}</td>
                      </tr>
                      <tr>
                        <td colSpan={3} className="p-3 text-right">
                          Desconto
                        </td>
                        <td className="p-3 text-right tabular-nums">- {money(p.discount_cents)}</td>
                      </tr>
                    </>
                  ) : null}
                  <tr>
                    <td colSpan={3} className="p-3 text-right font-semibold">
                      Total
                    </td>
                    <td className="p-3 text-right text-base font-semibold tabular-nums">{money(p.total_cents)}</td>
                  </tr>
                </tfoot>
              </table>
            </section>

            {p.notes ? (
              <section className="bg-card rounded-xl p-4 text-sm whitespace-pre-wrap shadow-card" aria-label="Observações">
                {p.notes}
              </section>
            ) : null}

            {p.status === "enviada" ? (
              <section className="bg-card grid gap-3 rounded-xl p-4 shadow-card" aria-label="Sua resposta">
                <h2 className="font-semibold">O que achou?</h2>
                <ActionForm action={decideProposalAction} className="grid gap-3">
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="t" value={t ?? ""} />
                  <TextareaField label="Comentário (opcional)" name="note" maxLength={500} rows={2} />
                  <div className="flex flex-wrap gap-2">
                    <SubmitButton name="decision" value="aceita" pendingLabel="Enviando…">
                      <CheckIcon /> Aceitar proposta
                    </SubmitButton>
                    <SubmitButton name="decision" value="recusada" variant="outline" pendingLabel="Enviando…">
                      <XIcon /> Recusar
                    </SubmitButton>
                  </div>
                </ActionForm>
              </section>
            ) : (
              <section className="bg-card flex items-center gap-2 rounded-xl p-4 text-sm shadow-card">
                <Badge variant={p.status === "aceita" ? "success" : p.status === "recusada" ? "destructive" : "warning"}>{PROPOSAL_STATUS_LABELS[p.status]}</Badge>
                {p.status === "expirada" ? "A validade desta proposta passou. Fale com a equipe para receber uma nova." : "Resposta registrada. Obrigado!"}
              </section>
            )}
            <p className="text-muted-foreground text-xs">Enviada por {p.org_name} pelo {brand}.</p>
          </>
        ) : (
          <div className="bg-card rounded-xl p-8 text-center shadow-card">
            <h1 className="text-xl font-semibold">Proposta não encontrada</h1>
            <p className="text-muted-foreground mt-1 text-sm">O link pode estar incompleto. Peça um novo para quem enviou.</p>
          </div>
        )}
      </div>
    </main>
  );
}
