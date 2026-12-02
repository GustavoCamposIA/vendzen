import { can } from "@leadify/core";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ActionForm, SubmitButton } from "@/components/form";
import { getCrmVisibility } from "@/server/services/crm-settings";
import { setCrmVisibilityAction } from "@/app/(app)/crm/actions";
import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";
import { getOrganization } from "@/server/services/organizations";
import { OrgSettingsForm } from "./org-settings-form";

export const metadata = { title: "Organização" };

export default async function OrganizationSettingsPage() {
  const { ctx } = await requireOrg("org.read");
  const [org, agentsSeeAll] = await Promise.all([getOrganization(ctx), getCrmVisibility(ctx)]);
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
      <Card>
        <CardHeader>
          <CardTitle>Carteira de clientes</CardTitle>
          <CardDescription>
            Por padrão, atendentes veem só os contatos e leads sob sua responsabilidade e os que estão sem responsável. Gerentes,
            administradores e leitores veem tudo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={setCrmVisibilityAction} className="grid max-w-lg gap-3">
            <fieldset disabled={!editable} className="flex items-start gap-2">
              <input id="f-agents_see_all" type="checkbox" name="agents_see_all" defaultChecked={agentsSeeAll} className="mt-0.5 size-4" />
              <Label htmlFor="f-agents_see_all" className="leading-snug font-normal">
                Atendentes veem a carteira de toda a equipe
              </Label>
            </fieldset>
            {editable ? (
              <div>
                <SubmitButton size="sm">Salvar</SubmitButton>
              </div>
            ) : null}
          </ActionForm>
        </CardContent>
      </Card>
    </>
  );
}
