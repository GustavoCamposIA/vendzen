"use client";

import { useActionState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { updateOrganizationAction } from "../../actions";

const TIMEZONES = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Belem",
  "America/Fortaleza",
  "America/Recife",
  "America/Cuiaba",
  "America/Porto_Velho",
  "America/Rio_Branco",
  "America/Noronha",
];

type Org = {
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  media_retention_days: number;
  mfa_required: boolean;
};

export function OrgSettingsForm({ org, editable }: { org: Org; editable: boolean }) {
  const [state, action] = useActionState(updateOrganizationAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action} className="grid max-w-lg gap-4" noValidate>
      <FormError state={state} />
      <fieldset disabled={!editable} className="grid gap-4">
        <Field label="Nome" name="name" defaultValue={org.name} required state={state} />
        <Field label="Identificador" name="slug_readonly" defaultValue={org.slug} readOnly disabled hint="Não pode ser alterado." />
        <div className="grid gap-1.5">
          <Label htmlFor="f-timezone">Fuso horário</Label>
          <select
            id="f-timezone"
            name="timezone"
            defaultValue={org.timezone}
            className="border-input bg-card shadow-field h-9 rounded-md border px-3 text-sm"
          >
            {(TIMEZONES.includes(org.timezone) ? TIMEZONES : [org.timezone, ...TIMEZONES]).map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace("America/", "").replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <Field label="Moeda" name="currency" defaultValue={org.currency} maxLength={3} hint="Código ISO, ex.: BRL." state={state} />
        <Field
          label="Retenção de mídia (dias)"
          name="media_retention_days"
          type="number"
          min={7}
          max={3650}
          defaultValue={org.media_retention_days}
          hint="Arquivos de conversas mais antigos que isso são apagados (LGPD)."
          state={state}
        />
        <div className="flex items-center justify-between gap-4 rounded-md border p-3">
          <div>
            <Label htmlFor="f-mfa">Exigir verificação em duas etapas</Label>
            <p className="text-muted-foreground text-xs">Todos os membros precisarão de um aplicativo autenticador.</p>
          </div>
          <Switch id="f-mfa" name="mfa_required" defaultChecked={org.mfa_required} />
        </div>
      </fieldset>
      {editable ? (
        <div>
          <SubmitButton>Salvar</SubmitButton>
        </div>
      ) : null}
    </form>
  );
}
