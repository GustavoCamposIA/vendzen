"use client";

import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** Mostra os códigos de recuperação UMA vez, com copiar. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <Alert>
      <AlertTitle>Guarde seus códigos de recuperação</AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>Cada código funciona uma única vez, se você perder o autenticador. Eles não serão mostrados de novo.</p>
        <ul className="grid grid-cols-2 gap-1 font-mono text-sm" aria-label="Códigos de recuperação">
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="justify-self-start"
          onClick={async () => {
            await navigator.clipboard.writeText(codes.join("\n"));
            toast.success("Códigos copiados.");
          }}
        >
          Copiar códigos
        </Button>
        {/* Navegação completa: o app relê a sessão já com o autenticador confirmado. */}
        <Button asChild size="sm" className="justify-self-start">
          <a href="/inicio">Já guardei, continuar</a>
        </Button>
      </AlertDescription>
    </Alert>
  );
}
