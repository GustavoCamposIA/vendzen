import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { periodTitle, previousPeriod } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { ReportView } from "@/components/results/report-view";
import { Button } from "@/components/ui/button";
import { requireOrg } from "@/server/session";
import { getResults } from "@/server/services/results";
import { ShareReport } from "./share-report";

export const metadata = { title: "Resultados" };

function nextPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const { ctx } = await requireOrg("reports.view");
  const { mes } = await searchParams;
  const data = await getResults(ctx, mes);
  const isCurrent = !mes || data.period !== mes || nextPeriod(data.period) > new Date().toISOString().slice(0, 7);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Resultados"
        description="O mês da clínica em números: agenda, atendimento e o que a IA fez. Compare com o mês anterior e mande o relatório para o cliente."
        actions={<ShareReport period={data.period} />}
      />
      <nav aria-label="Mês" className="flex items-center gap-2">
        <Button asChild size="icon" variant="outline" className="size-8">
          <Link href={`/analise/resultados?mes=${previousPeriod(data.period)}`} aria-label="Mês anterior">
            <ChevronLeftIcon />
          </Link>
        </Button>
        <p className="min-w-40 text-center text-sm font-semibold" aria-live="polite">
          {periodTitle(data.period)}
        </p>
        {isCurrent ? (
          <Button size="icon" variant="outline" className="size-8" disabled aria-label="Próximo mês">
            <ChevronRightIcon />
          </Button>
        ) : (
          <Button asChild size="icon" variant="outline" className="size-8">
            <Link href={`/analise/resultados?mes=${nextPeriod(data.period)}`} aria-label="Próximo mês">
              <ChevronRightIcon />
            </Link>
          </Button>
        )}
      </nav>
      <ReportView data={data} />
    </div>
  );
}
