import Link from "next/link";
import { CAPTURE_STATUS_LABELS, formatPhone } from "@vendzen/core";
import { StatusDot } from "@/components/automations/shared";
import { ActionForm, SubmitButton } from "@/components/form";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ActionState } from "@/lib/action-state";
import type { CaptureRow } from "@/server/services/capture";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

const TONE = { processado: "ok", recebido: "muted", ignorado: "warn", erro: "error" } as const;

type Summary = { name?: string | null; phone?: string | null; phone_raw?: string | null; email?: string | null };

/** Lista de recebimentos (o que chegou, o que virou contato/lead e o motivo de quem não virou). */
export function CaptureTable({ rows, timezone, showSource = true, reprocess }: { rows: CaptureRow[]; timezone: string; showSource?: boolean; reprocess: FormAction }) {
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, dateStyle: "short", timeStyle: "short" });
  if (rows.length === 0) return <p className="text-muted-foreground text-sm">Nada recebido ainda.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Quando</TableHead>
          {showSource ? <TableHead>Fonte</TableHead> : null}
          <TableHead>Dados</TableHead>
          <TableHead>Resultado</TableHead>
          <TableHead className="text-right">
            <span className="sr-only">Ações</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((c) => {
          const f = (c.fields ?? {}) as Summary;
          const who = [f.name, f.phone ? formatPhone(f.phone) : f.phone_raw, f.email].filter(Boolean).join(" · ");
          return (
            <TableRow key={c.id} className="align-top">
              <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                {fmt.format(new Date(c.received_at))}
                {c.is_test ? <span className="block text-xs">teste</span> : null}
              </TableCell>
              {showSource ? (
                <TableCell className="text-sm">
                  <Link href={`/canais/automacoes/captacao/${c.source_id}`} className="underline-offset-4 hover:underline">
                    {c.source_name}
                  </Link>
                </TableCell>
              ) : null}
              <TableCell className="max-w-xs text-sm">
                <span className="block truncate" title={who}>
                  {who || "—"}
                </span>
              </TableCell>
              <TableCell className="max-w-sm text-sm">
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={TONE[c.status]} /> {CAPTURE_STATUS_LABELS[c.status]}
                </span>
                {c.status === "processado" ? (
                  <span className="text-muted-foreground block text-xs">
                    {c.contact_id ? (
                      <Link href={`/crm/contatos/${c.contact_id}`} className="underline-offset-4 hover:underline">
                        {c.contact_name ?? "Contato"}
                      </Link>
                    ) : null}
                    {c.contact_created ? " (novo)" : " (já existia)"}
                    {c.lead_id ? (
                      <>
                        {" · "}
                        <Link href={`/crm/leads/${c.lead_id}`} className="underline-offset-4 hover:underline">
                          {c.lead_title ?? "Lead"}
                        </Link>
                        {c.lead_created ? " (novo)" : " (atualizado)"}
                      </>
                    ) : null}
                  </span>
                ) : c.reason ? (
                  <span className={c.status === "erro" ? "text-destructive block text-xs" : "text-muted-foreground block text-xs"}>{c.reason}</span>
                ) : null}
              </TableCell>
              <TableCell className="text-right">
                {c.status === "erro" || c.status === "ignorado" ? (
                  <ActionForm action={reprocess} toastErrors>
                    <input type="hidden" name="id" value={c.id} />
                    <SubmitButton size="sm" variant="outline">
                      Processar de novo
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
