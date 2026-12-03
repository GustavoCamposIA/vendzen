"use client";

import { useActionState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Field, FormError, SubmitButton, useActionToast } from "@/components/form";
import { initialActionState } from "@/lib/action-state";
import { updatePlatformSettingsAction } from "../actions";

type Settings = {
  signup_enabled: boolean;
  org_creation_open: boolean;
  mfa_required_for_admins: boolean;
  max_orgs_per_user: number;
};

export function PlatformSettingsForm({ settings }: { settings: Settings }) {
  const [state, action] = useActionState(updatePlatformSettingsAction, initialActionState);
  useActionToast(state);
  return (
    <form action={action} className="grid max-w-lg gap-4" noValidate>
      <FormError state={state} />
      <div className="flex items-center justify-between gap-4 rounded-md border p-3">
        <div>
          <Label htmlFor="f-signup">Cadastro aberto</Label>
          <p className="text-muted-foreground text-xs">Desligado, só cria conta quem recebeu convite.</p>
        </div>
        <Switch id="f-signup" name="signup_enabled" defaultChecked={settings.signup_enabled} />
      </div>
      <div className="flex items-center justify-between gap-4 rounded-md border p-3">
        <div>
          <Label htmlFor="f-org-creation">Qualquer conta cria empresa</Label>
          <p className="text-muted-foreground text-xs">
            Desligado (instalação própria), só um platform admin cria empresas; a equipe entra por convite.
          </p>
        </div>
        <Switch id="f-org-creation" name="org_creation_open" defaultChecked={settings.org_creation_open} />
      </div>
      <div className="flex items-center justify-between gap-4 rounded-md border p-3">
        <div>
          <Label htmlFor="f-admin-mfa">Exigir MFA de platform admins</Label>
          <p className="text-muted-foreground text-xs">Recomendado em produção.</p>
        </div>
        <Switch id="f-admin-mfa" name="mfa_required_for_admins" defaultChecked={settings.mfa_required_for_admins} />
      </div>
      <Field
        label="Organizações por usuário"
        name="max_orgs_per_user"
        type="number"
        min={1}
        max={100}
        defaultValue={settings.max_orgs_per_user}
        hint="Limite anti-abuso para quem cria organizações."
        state={state}
      />
      <div>
        <SubmitButton>Salvar</SubmitButton>
      </div>
    </form>
  );
}
