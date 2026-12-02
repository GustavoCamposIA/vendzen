import Link from "next/link";
import { Button } from "@/components/ui/button";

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
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-muted-foreground font-mono text-sm">{code}</p>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground">{body}</p>
      <div className="flex gap-2">
        {children}
        {homeLabel ? (
          <Button asChild variant="outline">
            <Link href="/inicio">{homeLabel}</Link>
          </Button>
        ) : null}
      </div>
    </main>
  );
}
