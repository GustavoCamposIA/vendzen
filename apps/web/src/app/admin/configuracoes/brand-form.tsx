"use client";

import { ActionForm, Field, SubmitButton } from "@/components/form";
import { updateBrandAction } from "../actions";

/** Marca da agência (Fase 12c): o nome que as clínicas veem no lugar de "Vendzen". */
export function BrandForm({ name, tagline }: { name: string; tagline: string }) {
  return (
    <ActionForm action={updateBrandAction} className="grid gap-3 sm:grid-cols-2">
      <Field label="Nome da marca" name="brand_name" defaultValue={name} maxLength={40} hint="Aparece na barra lateral, no título da aba e no relatório do cliente." />
      <Field label="Frase curta (opcional)" name="brand_tagline" defaultValue={tagline} maxLength={120} hint="Ex.: Atendimento inteligente para clínicas." />
      <div className="sm:col-span-2">
        <SubmitButton>Salvar marca</SubmitButton>
      </div>
    </ActionForm>
  );
}
