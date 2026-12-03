import Link from "next/link";
import { AlertTriangleIcon } from "lucide-react";
import { AUTOMATION_STATUS_LABELS, type AutomationTrigger } from "@vendzen/core";
import { RevealAction, StatusDot } from "@/components/automations/shared";
import { RuleEditor, type RuleDraft } from "@/components/automations/rule-editor";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { requireOrg } from "@/server/session";
import { automationEditorOptions, getAutomationRule } from "@/server/services/automations";
import { orgPrefs } from "@/server/services/crm-common";
import { dryRunAction, rotateRuleSecretAction, setRuleStatusAction, updateRuleAction } from "../actions";

export const metadata = { title: "Automação" };

export default async function AutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("automations.manage");
  const { id } = await params;
  const [rule, options, prefs] = await Promise.all([getAutomationRule(ctx, id), automationEditorOptions(ctx), orgPrefs(ctx)]);
  const initial: RuleDraft = {
    name: rule.name,
    description: rule.description,
    trigger: rule.trigger as AutomationTrigger,
    trigger_params: (rule.trigger_params ?? {}) as RuleDraft["trigger_params"],
    conditions: (rule.conditions ?? { mode: "all", items: [] }) as RuleDraft["conditions"],
    actions: (rule.actions ?? []) as RuleDraft["actions"],
    max_per_contact: rule.max_per_contact,
    window_hours: rule.window_hours,
    channel_session_id: rule.channel_session_id,
  };
  const hasWebhook = initial.actions.some((a) => a.type === "webhook_call");
  const tone = rule.status === "ativa" ? "ok" : rule.status === "pausada_por_erro" ? "error" : "muted";
  const reviewed = rule.reviewed_at
    ? `Ativada por ${rule.reviewed_by_name || "alguém da equipe"} em ${new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, dateStyle: "short", timeStyle: "short" }).format(new Date(rule.reviewed_at))}.`
    : null;

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["automation"]} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">
          <Link href="/canais/automacoes" className="underline-offset-4 hover:underline">
            Automações
          </Link>{" "}
          → {rule.name}
        </p>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm">
            <StatusDot tone={tone} /> {AUTOMATION_STATUS_LABELS[rule.status]}
          </span>
          <ActionForm action={setRuleStatusAction} toastErrors>
            <input type="hidden" name="id" value={rule.id} />
            <input type="hidden" name="status" value={rule.status === "ativa" ? "pausada" : "ativa"} />
            <SubmitButton size="sm" variant={rule.status === "ativa" ? "outline" : "default"}>
              {rule.status === "ativa" ? "Pausar" : "Ativar"}
            </SubmitButton>
          </ActionForm>
          <Button asChild size="sm" variant="ghost">
            <Link href={`/canais/automacoes/atividade?regra=${rule.id}`}>Ver execuções</Link>
          </Button>
        </div>
      </div>
      {reviewed ? <p className="text-muted-foreground text-xs">{reviewed}</p> : null}
      {rule.status === "pausada_por_erro" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertTitle>Pausada por erros seguidos</AlertTitle>
          <AlertDescription>Último erro: {rule.last_error ?? "—"}. Corrija a regra e ative de novo (o contador zera).</AlertDescription>
        </Alert>
      ) : null}
      {rule.status === "ativa" ? (
        <p className="text-muted-foreground text-sm">Esta automação está ativa: ao salvar, as mudanças valem para os próximos eventos (e ficam na auditoria).</p>
      ) : null}

      <RuleEditor key={rule.updated_at.toString()} ruleId={rule.id} initial={initial} options={options} saveAction={updateRuleAction} dryRun={dryRunAction} />

      {hasWebhook && rule.has_webhook_secret ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium">Segredo de assinatura do webhook</p>
          <p className="text-muted-foreground text-sm">Guardado cifrado; não dá para ver de novo. Gere outro se perdeu (o antigo para de valer).</p>
          <RevealAction
            action={rotateRuleSecretAction}
            id={rule.id}
            label="Gerar novo segredo"
            confirm="Gerar um novo segredo? O destino precisa passar a usar o novo."
            title="Novo segredo"
            fields={[{ key: "secret", label: "Segredo" }]}
          />
        </div>
      ) : null}
    </div>
  );
}
