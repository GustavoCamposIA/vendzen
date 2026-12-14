import { CalendarCheck2Icon, CalendarXIcon, ClockIcon, HandCoinsIcon, MessagesSquareIcon, RotateCcwIcon, SparklesIcon, UserPlusIcon } from "lucide-react";
import {
  delta,
  formatDurationShort,
  formatMoney,
  formatPercent,
  formatUsdMicros,
  periodLabel,
  resultsHighlights,
  resultsRates,
  type ResultsRaw,
} from "@vendzen/core";
import { StatCard } from "@/components/surfaces";
import { TableCard } from "@/components/surfaces";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ResultsPage } from "@/server/services/results";

const SOURCE_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  formulario: "Formulário",
  webhook: "Captação (site/anúncio)",
  agenda: "Agenda",
  import: "Importação",
  manual: "Cadastro manual",
  api: "API",
};

/** "+12% vs. mês anterior" (ou a diferença absoluta quando não há base). */
function vs(cur: number | null, prev: number | null, opts: { percentPoints?: boolean; lowerIsBetter?: boolean } = {}): string | undefined {
  const d = delta(cur, prev);
  if (!d) return undefined;
  if (d.diff === 0) return "igual ao mês anterior";
  const sign = d.diff > 0 ? "+" : "−";
  if (opts.percentPoints) return `${sign}${Math.round(Math.abs(d.diff) * 100)} p.p. vs. mês anterior`;
  if (d.relative === null) return `${sign}${Math.abs(d.diff)} vs. mês anterior`;
  return `${sign}${Math.round(Math.abs(d.relative) * 100)}% vs. mês anterior`;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 break-inside-avoid" aria-label={title}>
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{children}</div>
    </section>
  );
}

export function ReportView({ data, showCost = true }: { data: ResultsPage; showCost?: boolean }) {
  const c: ResultsRaw = data.current;
  const p: ResultsRaw = data.previous;
  const rc = resultsRates(c);
  const rp = resultsRates(p);
  const highlights = resultsHighlights(c, p);

  return (
    <div className="grid gap-6">
      {highlights.length ? (
        <div className="bg-accent/60 ring-primary/15 rounded-xl p-4 ring-1">
          <p className="text-sm font-semibold">Destaques de {periodLabel(data.period)}</p>
          <ul className="text-muted-foreground mt-1 list-disc pl-5 text-sm">
            {highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <Section title="Agenda">
        <StatCard label="Consultas marcadas" value={c.bookingsCreated} hint={vs(c.bookingsCreated, p.bookingsCreated)} icon={CalendarCheck2Icon} tone="primary" />
        <StatCard
          label="Comparecimento"
          value={formatPercent(rc.attendance)}
          hint={rc.attendance !== null ? `${c.attended} vieram · ${c.noShows} faltaram` : "Sem consultas encerradas"}
          icon={CalendarCheck2Icon}
          tone="lime"
        />
        <StatCard label="Presença confirmada" value={formatPercent(rc.confirmation)} hint={vs(rc.confirmation, rp.confirmation, { percentPoints: true })} icon={CalendarXIcon} />
        <StatCard label="Recuperadas" value={c.recovered} hint="Remarcaram depois de faltar ou desmarcar" icon={RotateCcwIcon} />
      </Section>

      <Section title="Atendimento">
        <StatCard label="Contatos novos" value={c.contactsNew} hint={vs(c.contactsNew, p.contactsNew)} icon={UserPlusIcon} />
        <StatCard label="Conversas novas" value={c.conversationsNew} hint={vs(c.conversationsNew, p.conversationsNew)} icon={MessagesSquareIcon} />
        <StatCard label="Primeira resposta" value={formatDurationShort(c.firstResponseMedianSec)} hint="Mediana" icon={ClockIcon} />
        <StatCard
          label="Resolvidas pela IA"
          value={formatPercent(rc.aiResolution)}
          hint={c.aiConversations ? `${c.aiConversations} conversas com a IA · ${c.handoffs} passaram para a equipe` : "Sem conversas com a IA"}
          icon={SparklesIcon}
        />
      </Section>

      <Section title="Resultado">
        <StatCard label="Consultas marcadas pela IA" value={c.bookingsByAi} hint={rc.aiBookingShare !== null ? `${formatPercent(rc.aiBookingShare)} do total` : undefined} icon={SparklesIcon} />
        <StatCard
          label="Follow-ups respondidos"
          value={formatPercent(rc.followupReply)}
          hint={c.followupsStarted ? `${c.followupsReplied} de ${c.followupsStarted}` : "Nenhum follow-up no mês"}
          icon={RotateCcwIcon}
        />
        <StatCard
          label="Vendas fechadas"
          value={c.leadsWon}
          hint={c.wonValueCents ? formatMoney({ amountCents: c.wonValueCents, currency: data.currency }) : vs(c.leadsWon, p.leadsWon)}
          icon={HandCoinsIcon}
        />
        {showCost ? <StatCard label="Custo da IA" value={formatUsdMicros(c.aiCostMicros)} hint={`Mês anterior: ${formatUsdMicros(p.aiCostMicros)}`} icon={SparklesIcon} /> : null}
      </Section>

      {data.sources.length ? (
        <section className="grid gap-3 break-inside-avoid" aria-label="Origem dos contatos">
          <h2 className="text-base font-semibold tracking-tight">De onde vieram os contatos</h2>
          <TableCard>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Origem</TableHead>
                  <TableHead className="text-right">Contatos</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.sources.map((s) => (
                  <TableRow key={s.source}>
                    <TableCell>{SOURCE_LABELS[s.source] ?? s.source}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.count}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        </section>
      ) : null}
    </div>
  );
}
