import { can } from "@leadify/core";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { getOrganization } from "@/server/services/organizations";
import { OrgSettingsForm } from "./org-settings-form";

export const metadata = { title: "Organização" };

export default async function OrganizationSettingsPage() {
  const { ctx } = await requireOrg("org.read");
  const org = await getOrganization(ctx);
  const editable = can(ctx.role, "org.update");
  return (
    <>
      <PageHeader
        title="Organização"
        description={editable ? "Dados gerais, fuso, moeda, retenção de mídia e política de segurança." : "Somente administradores alteram estes dados."}
      />
      <Card>
        <CardContent>
          <OrgSettingsForm
            editable={editable}
            org={{
              name: org.name,
              slug: org.slug,
              timezone: org.timezone,
              currency: org.currency,
              media_retention_days: org.media_retention_days,
              mfa_required: org.mfa_required,
            }}
          />
        </CardContent>
      </Card>
    </>
  );
}
