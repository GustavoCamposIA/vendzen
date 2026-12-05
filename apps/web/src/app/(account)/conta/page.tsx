import { withUser } from "@vendzen/db";
import { ROLE_LABELS } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getMemberships, requireUser } from "@/server/session";
import { ProfileForm } from "./profile-form";
import { SwitchOrgButton } from "./switch-org-button";

export const metadata = { title: "Minha conta" };

export default async function AccountPage() {
  const user = await requireUser();
  const [profile, memberships] = await Promise.all([
    withUser({ userId: user.id }, (trx) =>
      trx.selectFrom("profiles").select(["full_name", "email"]).where("id", "=", user.id).executeTakeFirst(),
    ),
    getMemberships(user.id),
  ]);

  return (
    <div className="grid gap-6">
      <PageHeader title="Minha conta" description="Seu perfil e as organizações em que você trabalha." icon="user" eyebrow="Conta" />
      <Card>
        <CardHeader>
          <CardTitle>Perfil</CardTitle>
          <CardDescription>{profile?.email ?? user.email}</CardDescription>
        </CardHeader>
        <CardContent>
          <ProfileForm fullName={profile?.full_name ?? ""} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Organizações</CardTitle>
          <CardDescription>Onde você trabalha no Vendzen.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y">
            {memberships.map((m) => (
              <li key={m.orgId} className="flex items-center justify-between gap-2 py-2">
                <span>
                  {m.name} <Badge variant="secondary">{ROLE_LABELS[m.role]}</Badge>
                </span>
                <SwitchOrgButton orgId={m.orgId} />
              </li>
            ))}
            {memberships.length === 0 ? <li className="text-muted-foreground py-2">Nenhuma ainda.</li> : null}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
