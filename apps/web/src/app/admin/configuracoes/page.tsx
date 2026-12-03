import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { getPlatformSettings } from "@/server/session";
import { PlatformSettingsForm } from "./settings-form";

export const metadata = { title: "Configurações" };

export default async function AdminSettings() {
  const s = await getPlatformSettings();
  return (
    <>
      <PageHeader title="Configurações da plataforma" description="Valem para toda a instalação." />
      <Card>
        <CardContent>
          <PlatformSettingsForm
            settings={{
              signup_enabled: s.signup_enabled,
              org_creation_open: s.org_creation_open,
              mfa_required_for_admins: s.mfa_required_for_admins,
              max_orgs_per_user: s.max_orgs_per_user,
            }}
          />
        </CardContent>
      </Card>
    </>
  );
}
