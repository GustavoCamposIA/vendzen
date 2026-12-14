"use client";

import { ActionForm, Field, SubmitButton, TextareaField } from "@/components/form";
import { installPackageAction } from "../actions";

type Question = { key: string; label: string; kind: "text" | "textarea"; required: boolean; max: number; placeholder?: string; help?: string; value: string };

export function InstallForm({ packageKey, questions }: { packageKey: string; questions: Question[] }) {
  return (
    <ActionForm action={installPackageAction} className="grid gap-4">
      <input type="hidden" name="package" value={packageKey} />
      {questions.map((q) =>
        q.kind === "textarea" ? (
          <TextareaField
            key={q.key}
            name={q.key}
            label={`${q.label}${q.required ? " *" : ""}`}
            hint={q.help}
            placeholder={q.placeholder}
            defaultValue={q.value}
            maxLength={q.max}
            rows={q.max > 1000 ? 6 : 3}
          />
        ) : (
          <Field
            key={q.key}
            name={q.key}
            label={`${q.label}${q.required ? " *" : ""}`}
            hint={q.help}
            placeholder={q.placeholder}
            defaultValue={q.value}
            maxLength={q.max}
          />
        ),
      )}
      <div>
        <SubmitButton pendingLabel="Instalando…">Instalar pacote</SubmitButton>
      </div>
    </ActionForm>
  );
}
