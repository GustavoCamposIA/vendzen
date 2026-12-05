import Link from "next/link";
import { EMPTY_FLOW, FlowEditor } from "@/components/followups/flow-editor";
import { requireOrg } from "@/server/session";
import { followupEditorOptions } from "@/server/services/followups";
import { createFlowAction, simulateFlowAction } from "../actions";

export const metadata = { title: "Novo follow-up" };

export default async function NewFollowupPage() {
  const { ctx } = await requireOrg("followups.manage");
  const options = await followupEditorOptions(ctx);
  return (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-sm">
        <Link href="/ia/follow-ups" className="underline-offset-4 hover:underline">
          Follow-ups
        </Link>{" "}
        → Novo
      </p>
      <FlowEditor initial={EMPTY_FLOW} options={options} saveAction={createFlowAction} simulate={simulateFlowAction} />
    </div>
  );
}
