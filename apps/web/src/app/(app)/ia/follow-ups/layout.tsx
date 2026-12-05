import { PageHeader } from "@/components/app-shell/page-header";
import { requireOrg } from "@/server/session";

export default async function FollowupsLayout({ children }: { children: React.ReactNode }) {
  await requireOrg("followups.manage");
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Follow-ups"
        description="Retome quem já falou com a empresa e parou de responder: mensagens em sequência, de texto fixo ou escritas pelo agente de IA. Para sozinho quando o cliente responde, e a equipe recebe um aviso."
      />
      {children}
    </div>
  );
}
