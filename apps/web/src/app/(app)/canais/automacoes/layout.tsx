import { PageHeader } from "@/components/app-shell/page-header";
import { SectionTabs } from "@/components/automations/shared";
import { requireOrg } from "@/server/session";

export default async function AutomationsLayout({ children }: { children: React.ReactNode }) {
  await requireOrg("automations.manage");
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Webhooks e automações"
        description="Receba leads de formulários, sites e outras ferramentas, e automatize o que acontece depois: QUANDO algo acontece, SE as condições batem, ENTÃO o Leadify faz as ações. Tudo fica registrado em Atividade."
      />
      <SectionTabs />
      {children}
    </div>
  );
}
