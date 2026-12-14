import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { PROPOSAL_STATUS_BADGE, PROPOSAL_STATUS_LABELS, formatMoney } from "@vendzen/core";
import { ActionForm, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ProposalListItem } from "@/server/services/proposals";
import { createProposalAction } from "@/app/(app)/crm/propostas/actions";

/** Propostas do contato ou do lead (Fase 14), com o botão de criar uma nova. */
export function ProposalsCard({ proposals, contactId, leadId, canCreate }: { proposals: ProposalListItem[]; contactId: string; leadId?: string; canCreate: boolean }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="grid gap-1">
          <CardTitle>Propostas</CardTitle>
          <CardDescription>PDF com os itens, enviado pelo WhatsApp.</CardDescription>
        </div>
        {canCreate ? (
          <ActionForm action={createProposalAction} toastErrors>
            <input type="hidden" name="contact_id" value={contactId} />
            {leadId ? <input type="hidden" name="lead_id" value={leadId} /> : null}
            <SubmitButton size="sm" variant="outline" pendingLabel="Criando…">
              <PlusIcon /> Nova proposta
            </SubmitButton>
          </ActionForm>
        ) : null}
      </CardHeader>
      <CardContent>
        {proposals.length ? (
          <ul className="grid gap-2" aria-label="Propostas">
            {proposals.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Link href={`/crm/propostas/${p.id}`} className="font-medium hover:underline">
                  #{p.number} · {p.title}
                </Link>
                <Badge variant={PROPOSAL_STATUS_BADGE[p.shown_status]}>{PROPOSAL_STATUS_LABELS[p.shown_status]}</Badge>
                <span className="ml-auto tabular-nums">{formatMoney({ amountCents: p.total_cents, currency: p.currency })}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">Nenhuma proposta ainda.</p>
        )}
      </CardContent>
    </Card>
  );
}
