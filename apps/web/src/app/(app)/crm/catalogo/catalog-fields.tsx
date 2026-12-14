import { CATALOG_KIND_LABELS } from "@vendzen/core";
import { Field, SelectField, TextareaField } from "@/components/form";
import type { CatalogItem } from "@/server/services/proposals";

const KINDS = Object.entries(CATALOG_KIND_LABELS).map(([value, label]) => ({ value, label }));

export function centsToInput(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Campos do item do catálogo (criar e editar). */
export function CatalogFields({ item }: { item?: CatalogItem }) {
  const k = item?.id ?? "novo";
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {item ? <input type="hidden" name="id" value={item.id} /> : null}
      <div className="sm:col-span-2">
        <Field id={`cat-name-${k}`} label="Nome" name="name" defaultValue={item?.name} maxLength={120} placeholder="Clareamento a laser" />
      </div>
      <Field id={`cat-price-${k}`} label="Preço (R$)" name="price" inputMode="decimal" defaultValue={item ? centsToInput(item.price_cents) : ""} placeholder="1.200,00" />
      <Field id={`cat-unit-${k}`} label="Unidade" name="unit" defaultValue={item?.unit ?? "un"} maxLength={20} hint="un, sessão, kit, hora…" />
      <SelectField id={`cat-kind-${k}`} label="Tipo" name="kind" options={KINDS} defaultValue={item?.kind ?? "servico"} />
      <Field id={`cat-sku-${k}`} label="Código (opcional)" name="sku" defaultValue={item?.sku ?? ""} maxLength={40} />
      <div className="sm:col-span-2">
        <TextareaField
          id={`cat-desc-${k}`}
          label="Descrição"
          name="description"
          defaultValue={item?.description ?? ""}
          maxLength={1000}
          rows={3}
          hint="Aparece na proposta e o agente de IA usa para explicar o item."
        />
      </div>
      {item ? (
        <SelectField
          id={`cat-active-${k}`}
          label="Situação"
          name="active"
          options={[
            { value: "true", label: "Ativo (aparece nas propostas e para o agente)" },
            { value: "false", label: "Inativo" },
          ]}
          defaultValue={item.active ? "true" : "false"}
        />
      ) : null}
    </div>
  );
}
