"use client";

import { useEffect } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ActionState } from "@/lib/action-state";

export function SubmitButton({
  children,
  pendingLabel = "Salvando…",
  ...props
}: React.ComponentProps<typeof Button> & { pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || props.disabled} aria-busy={pending} {...props}>
      {pending ? (
        <>
          <Loader2Icon className="animate-spin" aria-hidden /> {pendingLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

export function FormError({ state }: { state: ActionState }) {
  if (state.ok || !state.error) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>{state.error}</AlertDescription>
    </Alert>
  );
}

/** Mostra toast de sucesso/erro quando o estado da action muda. */
export function useActionToast(state: ActionState, success?: string) {
  useEffect(() => {
    if (state.ok && (state.message || success)) toast.success(state.message ?? success);
  }, [state, success]);
}

type FieldProps = React.ComponentProps<typeof Input> & {
  label: string;
  name: string;
  state?: ActionState;
  hint?: string;
};

export function Field({ label, name, state, hint, id, ...props }: FieldProps) {
  const fieldId = id ?? `f-${name}`;
  const error = state?.fieldErrors?.[name];
  const describedBy = [hint ? `${fieldId}-hint` : null, error ? `${fieldId}-error` : null].filter(Boolean).join(" ");
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={fieldId}>{label}</Label>
      <Input id={fieldId} name={name} aria-invalid={Boolean(error)} aria-describedby={describedBy || undefined} {...props} />
      {hint ? (
        <p id={`${fieldId}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${fieldId}-error`} className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
