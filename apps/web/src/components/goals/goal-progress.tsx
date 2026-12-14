import { GOAL_METRIC_INFO, GOAL_STATE_BADGE, GOAL_STATE_LABELS, formatGoalValue, type GoalMetric, type GoalState } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";

/** Barra de uma meta: feito / alvo, percentual e se está no ritmo do mês. */
export function GoalProgress({
  goal,
  label,
  currency,
}: {
  goal: { metric: GoalMetric; actual: number; target: number; percent: number; state: GoalState };
  label?: string;
  currency: string;
}) {
  const name = label ?? GOAL_METRIC_INFO[goal.metric].label;
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-medium">{name}</span>
        <Badge variant={GOAL_STATE_BADGE[goal.state]}>{GOAL_STATE_LABELS[goal.state]}</Badge>
      </div>
      <div
        className="bg-muted h-2 overflow-hidden rounded-full"
        role="progressbar"
        aria-label={`${name}: ${goal.percent}% da meta`}
        aria-valuenow={Math.min(goal.percent, 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`h-full rounded-full ${goal.state === "batida" ? "bg-highlight" : goal.state === "atras" || goal.state === "nao_bateu" ? "bg-amber-500" : "bg-primary"}`}
          style={{ width: `${Math.min(goal.percent, 100)}%` }}
        />
      </div>
      <p className="text-muted-foreground text-xs tabular-nums">
        {formatGoalValue(goal.metric, goal.actual, currency)} de {formatGoalValue(goal.metric, goal.target, currency)} · {goal.percent}%
      </p>
    </div>
  );
}
