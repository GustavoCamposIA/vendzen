import { MANAGER_NOTIFICATION_KINDS, MUTABLE_NOTIFICATION_KINDS, can } from "@vendzen/core";
import { PageHeader } from "@/components/app-shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrg } from "@/server/session";
import { getNotificationPreferences } from "@/server/services/notifications";
import { PreferencesForm } from "./preferences-form";

export const metadata = { title: "Avisos · Minha conta" };

export default async function NotificationPreferencesPage() {
  const { ctx, membership } = await requireOrg();
  const prefs = await getNotificationPreferences(ctx);
  // Avisos que só chegam a gerente e admin não aparecem para os outros papéis.
  const kinds = MUTABLE_NOTIFICATION_KINDS.filter((k) => can(ctx.role, "automations.manage") || !MANAGER_NOTIFICATION_KINDS.includes(k));
  return (
    <div className="grid gap-6">
      <PageHeader title="Avisos" description="Escolha quais avisos chegam para você, com som ou no navegador." icon="bell" eyebrow="Conta" />
      <Card>
        <CardHeader>
          <CardTitle>O que você recebe em {membership.name}</CardTitle>
          <CardDescription>
            Os avisos aparecem no sino, no topo da tela. Os avisos das automações sempre chegam: quem configurou foi o gerente.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PreferencesForm kinds={kinds} prefs={prefs} />
        </CardContent>
      </Card>
    </div>
  );
}
