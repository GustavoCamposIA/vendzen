/** Cor do selo de cada resultado de execução da IA. */
export const RUN_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  replied: "default",
  handoff: "secondary",
  skipped: "outline",
  superseded: "outline",
  transferred: "secondary",
  running: "outline",
  failed: "destructive",
  budget_blocked: "destructive",
};
