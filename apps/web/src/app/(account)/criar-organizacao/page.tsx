import { requireUser, getMemberships } from "@/server/session";
import { getRequestId } from "@/server/request";
import { canCreateOrganization } from "@/server/services/organizations";
import { Card, CardContent } from "@/components/ui/card";
import { CreateOrgForm } from "./create-org-form";

export const metadata = { title: "Criar organização" };

export default async function CreateOrganizationPage() {
  const user = await requireUser();
  const [memberships, allowed] = await Promise.all([
    getMemberships(user.id),
    canCreateOrganization(user.id, await getRequestId()),
  ]);
  if (!allowed) {
    return (
      <div className="grid gap-6">
        <h1 className="text-2xl font-semibold">Falta um convite</h1>
        <Card>
          <CardContent className="grid gap-2">
            <p>Nesta instalação do Vendzen, só o administrador cria empresas.</p>
            <p className="text-muted-foreground">
              Peça a quem já usa o Vendzen na sua empresa para convidar <strong>{user.email}</strong> em
              Configurações → Equipe. Depois é só abrir o link do convite.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Criar organização</h1>
        <p className="text-muted-foreground">
          {memberships.length
            ? "Você já participa de outras organizações; esta será criada à parte, com você como administrador."
            : "A organização é o espaço da sua empresa no Vendzen: equipe, funil, WhatsApp e IA ficam nela. Se você recebeu um convite, abra o link do e-mail em vez de criar uma nova."}
        </p>
      </div>
      <CreateOrgForm />
    </div>
  );
}
