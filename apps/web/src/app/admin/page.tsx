import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { platformStats } from "@/server/services/platform-admin";

export const metadata = { title: "Visão geral" };

export default async function AdminHome() {
  const s = await platformStats();
  const cards = [
    { label: "Organizações", value: s.orgs, hint: `${s.active_orgs} ativas` },
    { label: "Usuários", value: s.users, hint: "contas criadas" },
    { label: "Vínculos ativos", value: s.members, hint: "pessoas em organizações" },
  ];
  return (
    <>
      <PageHeader title="Visão geral" description="Números da instalação. Uso de IA e incidentes chegam nas próximas fases." />
      <div className="grid gap-4 sm:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.label}>
            <CardHeader>
              <CardDescription>{c.label}</CardDescription>
              <CardTitle className="text-3xl tabular-nums">{c.value}</CardTitle>
              <CardDescription>{c.hint}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>
    </>
  );
}
