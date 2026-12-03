"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useActionState, useEffect } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { cn } from "cn";

const TABS = [
  { href: "/canais/automacoes", label: "Automações" },
  { href: "/canais/automacoes/captacao", label: "Receber dados" },
  { href: "/canais/automacoes/atividade", label: "Atividade" },
];

/** Abas da seção (links: cada aba é uma página do servidor). */
export function SectionTabs() {
  const path = usePathname();
  const active = (href: string) =>
    href === "/canais/automacoes" ? path === href || (/^\/canais\/automacoes\/(?!captacao|atividade)/.test(path) && path !== href) : path.startsWith(href);
  return (
    <nav aria-label="Seções" className="bg-muted inline-flex w-fit gap-1 rounded-lg p-1">
      {TABS.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={active(t.href) ? "page" : undefined}
          className={cn(
            "rounded-md px-3 py-1 text-sm font-medium transition-colors",
            active(t.href) ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export function CopyButton({ value, label = "Copiar", done = "Copiado." }: { value: string; label?: string; done?: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        toast.success(done);
      }}
    >
      {label}
    </Button>
  );
}

/** Valor mostrado uma única vez (URL com token, segredo de assinatura). */
export function RevealOnce({
  title,
  description,
  items,
}: {
  title: string;
  description: string;
  items: { label: string; value: string; multiline?: boolean }[];
}) {
  return (
    <Alert>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>{description}</p>
        {items.map((it) => (
          <div key={it.label} className="grid gap-1">
            <span className="text-foreground text-xs font-medium">{it.label}</span>
            <div className="flex items-start gap-2">
              {it.multiline ? (
                <Textarea readOnly value={it.value} aria-label={it.label} rows={6} className="font-mono text-xs" />
              ) : (
                <Input readOnly value={it.value} aria-label={it.label} className="font-mono text-xs" />
              )}
              <CopyButton value={it.value} />
            </div>
          </div>
        ))}
      </AlertDescription>
    </Alert>
  );
}

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Botão que roda uma action e mostra o resultado "uma vez só" (nova URL, novo segredo):
 * `fields` diz quais chaves do `data` da action mostrar.
 */
export function RevealAction({
  action,
  id,
  label,
  confirm,
  title,
  description = "Copie agora: não aparece de novo.",
  fields,
  variant = "outline",
}: {
  action: FormAction;
  id: string;
  label: string;
  confirm?: string;
  title: string;
  description?: string;
  fields: { key: string; label: string; multiline?: boolean }[];
  variant?: React.ComponentProps<typeof Button>["variant"];
}) {
  const [state, formAction, pending] = useActionState(action, initialActionState);
  useEffect(() => {
    if (!state.ok && state.error) toast.error(state.error);
  }, [state]);
  return (
    <div className="grid gap-3">
      <form
        action={formAction}
        onSubmit={(e) => {
          if (confirm && !window.confirm(confirm)) e.preventDefault();
        }}
      >
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant={variant} size="sm" disabled={pending}>
          {pending ? "Gerando…" : label}
        </Button>
      </form>
      {state.ok && state.data ? (
        <RevealOnce
          title={title}
          description={description}
          items={fields.filter((f) => state.data?.[f.key]).map((f) => ({ label: f.label, value: String(state.data![f.key]), multiline: f.multiline }))}
        />
      ) : null}
    </div>
  );
}

export function StatusDot({ tone }: { tone: "ok" | "warn" | "error" | "muted" }) {
  const color = { ok: "bg-primary", warn: "bg-[var(--warning-text)]", error: "bg-destructive", muted: "bg-muted-foreground/40" }[tone];
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", color)} />;
}
