import { SproutIcon } from "lucide-react";
import { formatMoney } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Field, SelectField } from "@/components/form";
import { Label } from "@/components/ui/label";
import { formatDateOnly } from "@/lib/datetime";

/** Peças de exibição do CRM (servidor ou cliente). */

export const COLOR_CLASSES: Record<string, { dot: string; soft: string }> = {
  gray: { dot: "bg-zinc-400", soft: "bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100" },
  red: { dot: "bg-red-500", soft: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100" },
  orange: { dot: "bg-orange-500", soft: "bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-100" },
  amber: { dot: "bg-amber-500", soft: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100" },
  green: { dot: "bg-green-600", soft: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-100" },
  teal: { dot: "bg-teal-500", soft: "bg-teal-100 text-teal-900 dark:bg-teal-950 dark:text-teal-100" },
  blue: { dot: "bg-blue-500", soft: "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100" },
  violet: { dot: "bg-violet-500", soft: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-100" },
  pink: { dot: "bg-pink-500", soft: "bg-pink-100 text-pink-900 dark:bg-pink-950 dark:text-pink-100" },
};

export function colorOf(color: string | null | undefined) {
  return COLOR_CLASSES[color ?? "gray"] ?? COLOR_CLASSES.gray!;
}

export function StageBadge({ name, color }: { name: string; color: string | null }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${colorOf(color).soft}`}>
      <span className={`size-1.5 rounded-full ${colorOf(color).dot}`} aria-hidden />
      {name}
    </span>
  );
}

export function TagList({ tags, colors }: { tags: string[]; colors?: Record<string, string> }) {
  if (!tags?.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <span key={t} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${colorOf(colors?.[t]).soft}`}>
          {t}
        </span>
      ))}
    </span>
  );
}

export function money(cents: string | number | null | undefined, currency = "BRL") {
  return formatMoney({ amountCents: Number(cents ?? 0), currency });
}

/** Centavos → "1.234,56" para inputs. */
export function centsToInput(cents: string | number | null | undefined) {
  if (cents === null || cents === undefined || cents === "") return "";
  return (Number(cents) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const LEAD_STATUS_LABELS = { open: "Aberto", won: "Ganho", lost: "Perdido" } as const;

export function LeadStatusBadge({ status, vocabulary }: { status: string; vocabulary?: { won: string; lost: string } }) {
  if (status === "won") return <Badge variant="success">{vocabulary?.won ?? "Ganho"}</Badge>;
  if (status === "lost") return <Badge variant="destructive">{vocabulary?.lost ?? "Perdido"}</Badge>;
  return <Badge variant="secondary">Aberto</Badge>;
}

type Def = { key: string; label: string; type: string; options: string[]; required: boolean; archived_at: Date | string | null };

/** Inputs dos campos personalizados (nomes cf__<chave>; ver customFieldsFromForm). */
export function CustomFieldInputs({ defs, values }: { defs: Def[]; values?: Record<string, unknown> }) {
  const active = defs.filter((d) => !d.archived_at);
  if (!active.length) return null;
  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      <legend className="text-muted-foreground mb-2 text-xs font-medium uppercase">Campos personalizados</legend>
      {active.map((d) => {
        const name = `cf__${d.key}`;
        const v = values?.[d.key];
        const label = d.required ? `${d.label} *` : d.label;
        switch (d.type) {
          case "boolean":
            return (
              <div key={d.key} className="flex items-center gap-2 self-end pb-1">
                <input type="hidden" name={name} value="false" />
                <input id={`f-${name}`} type="checkbox" name={name} value="true" defaultChecked={v === true} className="size-4" />
                <Label htmlFor={`f-${name}`}>{d.label}</Label>
              </div>
            );
          case "select":
            return (
              <SelectField
                key={d.key}
                label={label}
                name={name}
                defaultValue={typeof v === "string" ? v : ""}
                placeholder="—"
                options={d.options.map((o) => ({ value: o, label: o }))}
              />
            );
          case "multiselect": {
            const selected = Array.isArray(v) ? (v as string[]) : [];
            return (
              <fieldset key={d.key} className="grid gap-1.5">
                <legend className="text-sm font-medium">{label}</legend>
                <input type="hidden" name={`${name}[]`} value="" />
                <div className="flex flex-wrap gap-3">
                  {d.options.map((o) => (
                    <label key={o} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" name={`${name}[]`} value={o} defaultChecked={selected.includes(o)} className="size-4" />
                      {o}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          }
          default:
            return (
              <Field
                key={d.key}
                label={label}
                name={name}
                type={d.type === "number" ? "text" : d.type === "date" ? "date" : d.type === "url" ? "url" : "text"}
                inputMode={d.type === "number" ? "decimal" : undefined}
                defaultValue={v === undefined || v === null ? "" : String(v)}
              />
            );
        }
      })}
    </fieldset>
  );
}

export function formatCustomValue(type: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (type === "boolean") return v ? "Sim" : "Não";
  if (type === "date") return formatDateOnly(String(v));
  if (type === "number") return Number(v).toLocaleString("pt-BR");
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

export function CustomFieldValues({ defs, values }: { defs: Def[]; values: Record<string, unknown> }) {
  const shown = defs.filter((d) => !d.archived_at || values[d.key] !== undefined);
  if (!shown.length) return null;
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {shown.map((d) => (
        <div key={d.key}>
          <dt className="text-muted-foreground text-xs">{d.label}</dt>
          <dd>
            {d.type === "url" && typeof values[d.key] === "string" ? (
              <a className="underline" href={String(values[d.key])} target="_blank" rel="noreferrer noopener">
                {String(values[d.key])}
              </a>
            ) : (
              formatCustomValue(d.type, values[d.key])
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function EmptyState({
  title,
  children,
  icon: Icon = SproutIcon,
}: {
  title: string;
  children?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="bg-card/70 text-muted-foreground border-primary/25 relative overflow-hidden rounded-xl border border-dashed px-6 py-10 text-center text-sm">
      <div aria-hidden className="bg-dots absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black,transparent_70%)]" />
      <div className="relative">
        <span aria-hidden className="bg-accent text-primary shadow-card ring-primary/10 mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl ring-1">
          <Icon className="size-5" />
        </span>
        <p className="text-foreground text-base font-semibold">{title}</p>
        {children ? <div className="mx-auto mt-1 max-w-md text-pretty">{children}</div> : null}
      </div>
    </div>
  );
}

export const ACTOR_KIND_LABELS: Record<string, string> = {
  user: "",
  api_token: "API",
  ai_agent: "IA",
  automation: "Automação",
  system: "Sistema",
};
