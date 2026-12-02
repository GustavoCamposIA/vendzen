import { Badge } from "@/components/ui/badge";

const LABELS: Record<string, string> = {
  mapping: "Aguardando colunas",
  queued: "Na fila",
  running: "Importando",
  done: "Concluída",
  failed: "Falhou",
  canceled: "Cancelada",
};

export function ImportStatusBadge({ status }: { status: string }) {
  const variant = status === "failed" ? "destructive" : status === "done" ? "default" : "secondary";
  return <Badge variant={variant}>{LABELS[status] ?? status}</Badge>;
}
