import { PageHeader } from "@/components/app-shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getPlatformSettings, requirePlatformAdmin } from "@/server/session";
import { BrandForm } from "./brand-form";
import { PlatformSettingsForm } from "./settings-form";

export const metadata = { title: "Configurações" };

export default async function AdminSettings() {
  await requirePlatformAdmin();
  const s = await getPlatformSettings();
  return (
    <>
      <PageHeader icon="settings" eyebrow="Sistema" title="Configurações da plataforma" description="Regras que valem para toda a instalação." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Acesso e segurança</CardTitle>
            <CardDescription>Quem pode criar conta e empresa, e o que se exige de quem administra a plataforma.</CardDescription>
          </CardHeader>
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
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Marca da agência</CardTitle>
            <CardDescription>Uma marca para toda a instalação: as clínicas veem este nome no lugar de “Vendzen”.</CardDescription>
          </CardHeader>
          <CardContent>
            <BrandForm name={s.brand_name} tagline={s.brand_tagline} />
          </CardContent>
        </Card>
        <Card className="from-accent/60 to-card h-fit bg-linear-to-b lg:col-start-3 lg:row-start-1">
          <CardHeader>
            <CardTitle>Instalação própria</CardTitle>
            <CardDescription>
              Numa instalação para uma empresa só, deixe o cadastro e a criação de empresas desligados: a equipe entra por convite e
              ninguém de fora cria conta. É assim que o instalador deixa uma instalação nova.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-muted-foreground text-sm">
            Para tornar alguém admin da plataforma, rode na VPS{" "}
            <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs break-all">bash /opt/vendzen/app/infra/admin-grant.sh e-mail</code>.
          </CardContent>
        </Card>
      </div>
    </>
  );
}
