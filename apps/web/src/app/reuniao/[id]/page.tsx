import { ManageBooking } from "@/components/agenda/manage-booking";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getManagedBooking } from "@/server/services/public-booking";

/** Link de remarcar/cancelar do e-mail (Fase 8a, ADR 0032): sem login, vale pelo token do link. */
export const dynamic = "force-dynamic";
export const metadata = { title: "Sua reunião", robots: { index: false } };

const STATUS: Record<string, string> = {
  cancelada: "Esta reunião foi cancelada.",
  realizada: "Esta reunião já aconteceu.",
  nao_compareceu: "Esta reunião já passou.",
};

export default async function ManagedBookingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { id } = await params;
  const { t } = await searchParams;
  const b = await getManagedBooking(id, t);

  return (
    <main className="bg-muted/40 min-h-dvh px-4 py-8 sm:py-12">
      <div className="mx-auto grid max-w-2xl gap-6">
        {b ? <p className="text-muted-foreground text-sm font-medium">{b.orgName}</p> : null}
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-2xl font-semibold tracking-tight">{b ? b.title : "Link inválido"}</h1>
            </CardTitle>
            {b ? <p className="text-muted-foreground text-sm">com {b.hostName}</p> : null}
          </CardHeader>
          <CardContent className="grid gap-4">
            {!b ? (
              <p className="text-sm">Este link não vale (ou foi copiado pela metade). Abra de novo pelo e-mail da confirmação.</p>
            ) : !b.changeable ? (
              <p className="text-sm">{STATUS[b.status] ?? "Esta reunião não pode mais ser alterada por aqui. Fale com a empresa."}</p>
            ) : (
              <>
                {b.meetUrl ? (
                  <p className="text-sm">
                    Link da reunião:{" "}
                    <a href={b.meetUrl} className="text-primary break-all underline">
                      {b.meetUrl}
                    </a>
                  </p>
                ) : null}
                <ManageBooking id={b.id} token={t ?? ""} start={b.start} reschedulable={b.reschedulable} rescheduleByChat={b.rescheduleByChat} />
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
