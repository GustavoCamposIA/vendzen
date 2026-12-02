import * as rruleNs from "rrule";

// No Node ESM o pacote chega como CJS (só `default`); em bundlers, como ESM com exports nomeados.
type RRuleModule = typeof import("rrule");
const ns = rruleNs as unknown as RRuleModule & { default?: RRuleModule };
const RRule = ns.RRule ?? ns.default!.RRule;

/** Presets oferecidos na tela; a API aceita qualquer RRULE do subconjunto validado no banco. */
export const RECURRENCE_PRESETS = [
  { value: "", label: "Não se repete" },
  { value: "FREQ=DAILY", label: "Todo dia" },
  { value: "FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", label: "Dias úteis" },
  { value: "FREQ=WEEKLY", label: "Toda semana" },
  { value: "FREQ=WEEKLY;INTERVAL=2", label: "A cada 2 semanas" },
  { value: "FREQ=MONTHLY", label: "Todo mês" },
  { value: "FREQ=YEARLY", label: "Todo ano" },
] as const;

export const RECURRENCE_PATTERN = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/;

export function describeRecurrence(rule: string | null | undefined): string {
  if (!rule) return "";
  return RECURRENCE_PRESETS.find((p) => p.value === rule)?.label ?? "Personalizada";
}

/**
 * Próxima ocorrência estritamente depois de `after`, mantendo a hora de `anchor`
 * (o vencimento atual). null se a regra for inválida ou terminar.
 */
export function nextOccurrence(rule: string, anchor: Date, after: Date = anchor): Date | null {
  if (!RECURRENCE_PATTERN.test(rule)) return null;
  try {
    const r = new RRule({ ...RRule.parseString(rule), dtstart: anchor });
    return r.after(after > anchor ? after : anchor, false);
  } catch {
    return null;
  }
}
