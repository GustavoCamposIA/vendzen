import { notFound } from "next/navigation";
import { ClockIcon, MapPinIcon, PhoneIcon, VideoIcon, LinkIcon } from "lucide-react";
import { BookingWidget } from "@/components/agenda/booking-widget";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getPublicType } from "@/server/services/public-booking";

/** Página pública de agendamento (Fase 8a, ADR 0032): sem login, resolvida pelo caminho. */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ org: string; tipo: string }> };

export async function generateMetadata({ params }: Params) {
  const { org, tipo } = await params;
  const page = await getPublicType(org, tipo);
  return { title: page ? `${page.type.name} · ${page.org.name}` : "Agendamento", robots: { index: false } };
}

const PLACE: Record<string, { icon: typeof VideoIcon; label: string }> = {
  google_meet: { icon: VideoIcon, label: "Google Meet (o link vai no e-mail)" },
  telefone: { icon: PhoneIcon, label: "Por telefone" },
  presencial: { icon: MapPinIcon, label: "Presencial" },
  link: { icon: LinkIcon, label: "Online (o link vai no e-mail)" },
};

export default async function PublicBookingPage({ params }: Params) {
  const { org, tipo } = await params;
  const page = await getPublicType(org, tipo);
  if (!page) notFound();
  const { type } = page;
  const place = PLACE[type.locationKind] ?? PLACE.link!;
  const PlaceIcon = place.icon;

  return (
    <main className="bg-muted/40 min-h-dvh px-4 py-8 sm:py-12">
      <div className="mx-auto grid max-w-3xl gap-6">
        <p className="text-muted-foreground text-sm font-medium">{page.org.name}</p>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-2xl font-semibold tracking-tight">{type.name}</h1>
            </CardTitle>
            <p className="text-muted-foreground text-sm">com {type.hostName}</p>
          </CardHeader>
          <CardContent className="grid gap-6">
            <ul className="text-muted-foreground grid gap-1.5 text-sm">
              <li className="flex items-center gap-2">
                <ClockIcon className="size-4" aria-hidden /> {type.durationMinutes} minutos
              </li>
              <li className="flex items-center gap-2">
                <PlaceIcon className="size-4" aria-hidden /> {type.address ? `${place.label}: ${type.address}` : place.label}
              </li>
            </ul>
            {type.description ? <p className="text-sm whitespace-pre-wrap">{type.description}</p> : null}
            <BookingWidget orgSlug={page.org.slug} typeSlug={type.slug} title={type.name} questions={type.questions} />
          </CardContent>
        </Card>
        <p className="text-muted-foreground text-center text-xs">Agendamento pelo Vendzen</p>
      </div>
    </main>
  );
}
