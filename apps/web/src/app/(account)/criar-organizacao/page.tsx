import { requireUser, getMemberships } from "@/server/session";
import { CreateOrgForm } from "./create-org-form";

export const metadata = { title: "Criar organização" };

export default async function CreateOrganizationPage() {
  const user = await requireUser();
  const memberships = await getMemberships(user.id);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Criar organização</h1>
        <p className="text-muted-foreground">
          {memberships.length
            ? "Você já participa de outras organizações; esta será criada à parte, com você como administrador."
            : "A organização é o espaço da sua empresa no Leadify: equipe, funil, WhatsApp e IA ficam nela. Se você recebeu um convite, abra o link do e-mail em vez de criar uma nova."}
        </p>
      </div>
      <CreateOrgForm />
    </div>
  );
}
