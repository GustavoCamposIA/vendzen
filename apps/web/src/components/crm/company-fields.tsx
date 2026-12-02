import { formatCnpj, formatPhone } from "@leadify/core";
import { Field } from "@/components/form";

type Company = {
  cnpj?: string | null;
  legal_name?: string | null;
  phone_e164?: string | null;
  email?: string | null;
  website?: string | null;
  tags?: string[];
};

/** Campos da empresa (criar e editar). */
export function CompanyFields({ company }: { company?: Company }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="CNPJ"
        name="cnpj"
        inputMode="numeric"
        defaultValue={company?.cnpj ? formatCnpj(company.cnpj) : ""}
        hint="Com CNPJ, buscamos os dados públicos na Receita."
      />
      <Field label="Razão social" name="legal_name" defaultValue={company?.legal_name ?? ""} />
      <Field label="Telefone" name="phone" inputMode="tel" defaultValue={company?.phone_e164 ? formatPhone(company.phone_e164) : ""} />
      <Field label="E-mail" name="email" type="email" defaultValue={company?.email ?? ""} />
      <Field label="Site" name="website" placeholder="empresa.com.br" defaultValue={company?.website ?? ""} />
      <Field label="Etiquetas" name="tags" defaultValue={company?.tags?.join(", ") ?? ""} hint="Separe por vírgula." />
    </div>
  );
}
