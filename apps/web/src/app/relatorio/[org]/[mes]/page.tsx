import { periodLabel } from "@vendzen/core";
import { ReportView } from "@/components/results/report-view";
import { PrintButton } from "@/components/results/print-button";
import { brandName } from "@/server/services/branding";
import { publicReport } from "@/server/services/results";

/** Relatório do mês para o cliente (Fase 12d): sem login, vale pelo HMAC e pela validade do link. */
export const dynamic = "force-dynamic";
export const metadata = { title: "Relatório do mês", robots: { index: false } };

export default async function PublicReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; mes: string }>;
  searchParams: Promise<{ e?: string; t?: string }>;
}) {
  const { org, mes } = await params;
  const { e, t } = await searchParams;
  const [data, brand] = await Promise.all([publicReport(org, mes, e ?? null, t ?? null), brandName()]);

  return (
    <main className="bg-muted/40 min-h-dvh px-4 py-8 print:bg-white sm:py-12">
      <div className="mx-auto grid max-w-5xl gap-6">
        {data ? (
          <>
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-muted-foreground text-sm font-medium">{data.orgName}</p>
                <h1 className="text-2xl font-semibold tracking-tight">Relatório de {periodLabel(data.period)}</h1>
              </div>
              <PrintButton />
            </header>
            <ReportView data={data} showCost={false} />
            <p className="text-muted-foreground text-xs">Gerado por {brand}. Números do sistema de atendimento da clínica; nenhum dado de paciente aparece aqui.</p>
          </>
        ) : (
          <div className="bg-card rounded-xl p-8 text-center shadow-card">
            <h1 className="text-xl font-semibold">Link inválido ou vencido</h1>
            <p className="text-muted-foreground mt-1 text-sm">Peça um link novo para quem enviou o relatório.</p>
          </div>
        )}
      </div>
    </main>
  );
}
