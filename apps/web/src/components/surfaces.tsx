import Link from "next/link";
import { cn } from "cn";

/**
 * Superfícies do visual "SaaS" do app (servidor ou cliente): barra de filtros, cartões de número e
 * título de seção. Cores só pelos tokens do tema (ADR 0015).
 */

/** Barra de filtros acima de uma lista: cartão baixo com os campos alinhados pela base. */
export const FILTER_BAR_CLASS =
  "bg-card/85 flex flex-wrap items-end gap-3 rounded-xl p-3 shadow-card ring-1 ring-border/80 backdrop-blur [&_label]:text-xs [&_label]:font-medium [&_label]:text-muted-foreground";

type Tone = "primary" | "lime" | "neutral" | "warning" | "danger";

const TONES: Record<Tone, string> = {
  primary: "from-primary to-chart-2 text-highlight",
  lime: "from-highlight to-chart-4 text-highlight-foreground",
  neutral: "from-accent to-secondary text-primary",
  warning: "from-amber-200 to-amber-100 text-amber-900",
  danger: "from-red-200 to-red-100 text-red-900",
};

/** Número de destaque (painéis de uso, listas com resumo). `href` vira link no cartão todo. */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "neutral",
  href,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: Tone;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{label}</p>
        {Icon ? (
          <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg bg-linear-to-br shadow-sm", TONES[tone])}>
            <Icon className="size-4" />
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {hint ? <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p> : null}
    </>
  );
  const base = cn(
    "bg-card relative block overflow-hidden rounded-xl p-4 shadow-card ring-1 ring-border/80",
    href && "hover:shadow-card-hover hover:ring-primary/30 transition-shadow focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2",
    className,
  );
  return href ? (
    <Link href={href} className={base}>
      {body}
    </Link>
  ) : (
    <div className={base}>{body}</div>
  );
}

/** Título de seção dentro de uma página (sem cartão em volta). */
export function SectionTitle({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </div>
  );
}

const AVATAR_TONES = [
  "from-primary to-chart-2 text-highlight",
  "from-chart-2 to-chart-3 text-white",
  "from-highlight to-chart-4 text-highlight-foreground",
  "from-accent to-secondary text-primary",
  "from-chart-3 to-chart-4 text-highlight-foreground",
];

function initialsOf(name: string) {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter((p) => /\p{L}|\d/u.test(p));
  // Primeira letra ou dígito de cada parte ("(Sorriso)" vira "S", não "(").
  const first = (p: string | undefined) => p?.match(/[\p{L}\d]/u)?.[0] ?? "";
  return (first(parts[0]) + (parts.length > 1 ? first(parts.at(-1)) : "")).toUpperCase() || "?";
}

/** Bolinha com as iniciais (cor fixa por nome, dos tons da marca). Decorativa: o nome fica ao lado. */
export function Initials({ name, className }: { name: string; className?: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-linear-to-br text-xs font-semibold shadow-sm ring-2 ring-card",
        AVATAR_TONES[h % AVATAR_TONES.length],
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}

/** Abas em "pílula" feitas de links (filtros por endereço). */
export function SegmentedLinks({
  label,
  items,
  className,
}: {
  label: string;
  items: Array<{ href: string; label: React.ReactNode; active: boolean }>;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("bg-muted flex rounded-lg p-0.5", className)}>
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={i.active ? "page" : undefined}
          className={cn(
            "flex-1 rounded-md px-3 py-1 text-center text-sm font-medium whitespace-nowrap transition-colors",
            i.active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/** Cartão sem respiro para uma tabela solta na página (a tabela encosta nas bordas). */
export function TableCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("bg-card shadow-card ring-border/80 overflow-hidden rounded-xl ring-1", className)}>{children}</div>;
}
