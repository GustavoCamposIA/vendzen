import Link from "next/link";
import { AUTOMATION_TEMPLATES } from "@leadify/core";
import { RuleEditor, type RuleDraft } from "@/components/automations/rule-editor";
import { requireOrg } from "@/server/session";
import { automationEditorOptions } from "@/server/services/automations";
import { createRuleAction, dryRunAction } from "../actions";

export const metadata = { title: "Nova automação" };

export default async function NewAutomationPage({ searchParams }: { searchParams: Promise<{ modelo?: string }> }) {
  const { ctx } = await requireOrg("automations.manage");
  const { modelo } = await searchParams;
  const options = await automationEditorOptions(ctx);
  const template = AUTOMATION_TEMPLATES.find((t) => t.key === modelo);
  const initial: RuleDraft = {
    name: template?.name ?? "",
    description: template?.description ?? "",
    trigger: template?.trigger ?? "capture.received",
    trigger_params: template?.trigger_params ?? {},
    conditions: { mode: "all", items: [] },
    actions: (template?.actions ?? [{ type: "tag_add", target: "contact", tag: "" }]) as RuleDraft["actions"],
    max_per_contact: 1,
    window_hours: 24,
    channel_session_id: null,
  };
  return (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-sm">
        <Link href="/canais/automacoes" className="underline-offset-4 hover:underline">
          Automações
        </Link>{" "}
        → Nova{template ? ` (modelo “${template.name}”)` : ""}
      </p>
      <RuleEditor initial={initial} options={options} saveAction={createRuleAction} dryRun={dryRunAction} />
    </div>
  );
}
