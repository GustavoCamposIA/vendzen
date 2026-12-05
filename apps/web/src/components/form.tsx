"use client";

import { createContext, useActionState, useContext, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState, type ActionState } from "@/lib/action-state";

/** Estado da action do formulário mais próximo (para erros por campo). */
const FormStateContext = createContext<ActionState | undefined>(undefined);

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

/** Toast de sucesso e de erro (para formulários sem área de erro visível). */
export function useResultToast(state: ActionState) {
  useEffect(() => {
    if (state.ok && state.message) toast.success(state.message);
    if (!state.ok && state.error) toast.error(state.error);
  }, [state]);
}

function useFieldError(name: string, state?: ActionState) {
  const ctx = useContext(FormStateContext);
  return (state ?? ctx)?.fieldErrors?.[name];
}

function FieldShell({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string, hint?: string, error?: string) {
  return [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
}

type FieldProps = React.ComponentProps<typeof Input> & {
  label: string;
  name: string;
  state?: ActionState;
  hint?: string;
};

export function Field({ label, name, state, hint, id, ...props }: FieldProps) {
  const fieldId = id ?? `f-${name}`;
  const error = useFieldError(name, state);
  return (
    <FieldShell id={fieldId} label={label} hint={hint} error={error}>
      <Input id={fieldId} name={name} aria-invalid={Boolean(error)} aria-describedby={describedBy(fieldId, hint, error)} {...props} />
    </FieldShell>
  );
}

export const SELECT_CLASS =
  "border-input bg-card shadow-field h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive disabled:opacity-50";

/** <select> nativo com rótulo (acessível e leve). */
export function SelectField({
  label,
  name,
  options,
  hint,
  id,
  placeholder,
  ...props
}: React.ComponentProps<"select"> & {
  label: string;
  name: string;
  hint?: string;
  placeholder?: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  const fieldId = id ?? `f-${name}`;
  const error = useFieldError(name);
  return (
    <FieldShell id={fieldId} label={label} hint={hint} error={error}>
      <select
        id={fieldId}
        name={name}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy(fieldId, hint, error)}
        className={SELECT_CLASS}
        {...props}
      >
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function TextareaField({
  label,
  name,
  hint,
  id,
  ...props
}: React.ComponentProps<"textarea"> & { label: string; name: string; hint?: string }) {
  const fieldId = id ?? `f-${name}`;
  const error = useFieldError(name);
  return (
    <FieldShell id={fieldId} label={label} hint={hint} error={error}>
      <Textarea id={fieldId} name={name} aria-invalid={Boolean(error)} aria-describedby={describedBy(fieldId, hint, error)} {...props} />
    </FieldShell>
  );
}

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Formulário ligado a uma Server Action: erro geral, erros por campo (via contexto) e
 * toast de sucesso. `resetOnSuccess` limpa os campos; `toastErrors` troca o alerta por toast.
 */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  toastErrors = false,
  ...props
}: Omit<React.ComponentProps<"form">, "action"> & { action: FormAction; resetOnSuccess?: boolean; toastErrors?: boolean }) {
  const [state, formAction] = useActionState(action, initialActionState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && state.message) toast.success(state.message);
    if (toastErrors && !state.ok && state.error) toast.error(state.error);
    if (state.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess, toastErrors]);
  return (
    <FormStateContext.Provider value={state}>
      <form ref={ref} action={formAction} className={className} noValidate {...props}>
        {toastErrors ? null : <FormError state={state} />}
        {children}
      </form>
    </FormStateContext.Provider>
  );
}

/** Botão que abre um diálogo com um formulário; fecha sozinho quando a action dá certo. */
export function FormDialog({
  action,
  title,
  description,
  trigger,
  triggerVariant = "default",
  triggerSize = "default",
  submitLabel = "Salvar",
  children,
  wide = false,
}: {
  action: FormAction;
  title: string;
  description?: string;
  trigger: React.ReactNode;
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
  triggerSize?: React.ComponentProps<typeof Button>["size"];
  submitLabel?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={triggerVariant} size={triggerSize}>
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent className={wide ? "sm:max-w-2xl" : undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {open ? (
          <DialogForm action={action} submitLabel={submitLabel} onDone={() => setOpen(false)}>
            {children}
          </DialogForm>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DialogForm({
  action,
  submitLabel,
  onDone,
  children,
}: {
  action: FormAction;
  submitLabel: string;
  onDone: () => void;
  children: React.ReactNode;
}) {
  const [state, formAction] = useActionState(action, initialActionState);
  useEffect(() => {
    if (state.ok) {
      if (state.message) toast.success(state.message);
      onDone();
    }
  }, [state, onDone]);
  return (
    <FormStateContext.Provider value={state}>
      <form action={formAction} className="grid max-h-[70vh] gap-4 overflow-y-auto p-0.5" noValidate>
        <FormError state={state} />
        {children}
        {/* Dentro da área que rola: sem as margens negativas do rodapé (geravam rolagem lateral), preso embaixo. */}
        <DialogFooter className="bg-muted sticky bottom-0 m-0 rounded-lg">
          <SubmitButton>{submitLabel}</SubmitButton>
        </DialogFooter>
      </form>
    </FormStateContext.Provider>
  );
}

/** Botão de envio que pede confirmação antes (ações destrutivas). */
export function ConfirmSubmit({
  message,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { message: string }) {
  return (
    <Button
      type="submit"
      {...props}
      onClick={(e) => {
        if (!window.confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </Button>
  );
}
