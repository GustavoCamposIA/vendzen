import { compactDiff, lineDiff, versionChanges, type VersionForDiff } from "@vendzen/core";

/**
 * O que mudou de uma versão do agente para a seguinte (Fase 16): campos em frases curtas e as
 * instruções linha a linha (+ verde, − vermelho, iguais recolhidas). Só leitura.
 */
export function VersionDiff({ before, after, names }: { before: VersionForDiff; after: VersionForDiff; names: Record<string, string> }) {
  const changes = versionChanges(before, after, (id) => names[id] ?? "excluído");
  const lines = compactDiff(lineDiff(before.system_prompt, after.system_prompt));
  const promptChanged = lines.some((l) => l.kind === "add" || l.kind === "del");
  if (!changes.length && !promptChanged) return <p className="text-muted-foreground text-xs">Nada mudou em relação à versão anterior.</p>;
  return (
    <div className="grid gap-2">
      {changes.length ? (
        <ul className="grid gap-0.5 text-xs">
          {changes.map((c) => (
            <li key={c.field}>
              <span className="font-medium">{c.field}:</span> <span className="text-muted-foreground line-through">{c.before}</span> → {c.after}
            </li>
          ))}
        </ul>
      ) : null}
      {promptChanged ? (
        <div className="bg-muted/50 max-h-72 overflow-auto rounded border font-mono text-xs" role="group" aria-label="Instruções: o que mudou">
          {lines.map((l, i) =>
            l.kind === "gap" ? (
              <p key={i} className="text-muted-foreground px-2 py-0.5 italic">
                … {l.count} linha(s) igual(is)
              </p>
            ) : (
              <p
                key={i}
                className={`px-2 py-0.5 whitespace-pre-wrap ${l.kind === "add" ? "bg-highlight/20" : l.kind === "del" ? "bg-destructive/10 line-through" : ""}`}
              >
                <span aria-hidden className="mr-2 inline-block w-3 select-none">
                  {l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}
                </span>
                <span className="sr-only">{l.kind === "add" ? "Entrou: " : l.kind === "del" ? "Saiu: " : ""}</span>
                {l.text || " "}
              </p>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
