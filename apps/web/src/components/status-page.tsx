import Link from "next/link";
import { CompassIcon, ShieldAlertIcon, TriangleAlertIcon, WrenchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  "403": ShieldAlertIcon,
  "404": CompassIcon,
  "503": WrenchIcon,
};

/** Layout comum das páginas 403/404/500/503. */
export function StatusPage({
  code,
  title,
  body,
  children,
  homeLabel,
}: {
  code: string;
  title: string;
  body: string;
  homeLabel?: string;
  children?: React.ReactNode;
}) {
  const Icon = ICONS[code] ?? TriangleAlertIcon;
  return (
    <main className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="bg-card shadow-card ring-border/80 relative w-full max-w-md overflow-hidden rounded-2xl px-8 py-10 text-center ring-1">
        <div aria-hidden className="bg-dots absolute inset-x-0 top-0 h-32 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative flex flex-col items-center gap-4">
          <span aria-hidden className="from-primary to-chart-2 text-highlight shadow-card flex size-14 items-center justify-center rounded-2xl bg-linear-to-br">
            <Icon className="size-7" />
          </span>
          <p className="text-muted-foreground bg-muted rounded-full px-2.5 py-0.5 font-mono text-xs">{code}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-muted-foreground text-pretty">{body}</p>
          <div className="flex flex-wrap justify-center gap-2">
            {children}
            {homeLabel ? (
              <Button asChild variant="outline">
                <Link href="/inicio">{homeLabel}</Link>
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}
