import Link from "next/link";
import { PageHeader } from "@/components/app-shell/page-header";
import { OfficeView } from "@/components/ai/office/office-view";
import { EmptyState } from "@/components/crm/ui";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { requireOrg } from "@/server/session";
import { orgPrefs } from "@/server/services/crm-common";
import { getAgentOffice } from "@/server/services/office";

export const metadata = { title: "Escritório dos agentes" };

/** Fase 7 (ADR 0030): cada agente de IA na sua sala, fazendo o que está fazendo agora. Só leitura. */
export default async function OfficePage() {
  const { ctx } = await requireOrg("ai.runs.view");
  const [office, prefs] = await Promise.all([getAgentOffice(ctx), orgPrefs(ctx)]);

  return (
    <div className="grid gap-6">
      <RealtimeRefresh kinds={["ai_run", "ai_alert", "conversation"]} />
      <PageHeader
        title="Escritório dos agentes"
        description="Cada agente de IA na sua sala, ao vivo: quem está pensando, atendendo, livre ou parado, e por quê. Clique num agente para ver as conversas e as últimas ações."
      />
      {office.agents.length === 0 ? (
        <EmptyState title="O escritório está vazio">
          Crie um agente de IA e ele ganha uma sala aqui.{" "}
          <Button asChild variant="link" className="h-auto p-0 underline">
            <Link href="/ia/agentes">Ir para Agentes</Link>
          </Button>
        </EmptyState>
      ) : (
        <OfficeView office={office} timezone={prefs.timezone} />
      )}
    </div>
  );
}
