"use client";

import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function CopyText({ text, label }: { text: string; label: string }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={label}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        toast.success("Copiado.");
      }}
    >
      <CopyIcon /> Copiar
    </Button>
  );
}
