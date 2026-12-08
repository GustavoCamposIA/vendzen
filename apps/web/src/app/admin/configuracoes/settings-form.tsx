"use client";

import { useActionState } from "react";
import { Building2Icon, KeyRoundIcon, UserPlusIcon } from "lucide-react";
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
    <form action={action} className="grid gap-3" noValidate>
      <FormError state={state} />
      <div className="bg-muted/30 hover:bg-muted/50 flex items-center justify-between gap-4 rounded-xl border p-4 transition-colors">
        <span aria-hidden className="bg-accent text-primary ring-primary/10 flex size-9 shrink-0 items-center justify-center rounded-lg ring-1">
          <UserPlusIcon className="size-4" />
        </span>
        <div className="flex-1">
          <Label htmlFor="f-signup">Cadastro aberto</Label>
          <p className="text-muted-foreground text-xs">Desligado, só cria conta quem recebeu convite.</p>
        </div>
        <Switch id="f-signup" name="signup_enabled" defaultChecked={settings.signup_enabled} />
      </div>
      <div className="bg-muted/30 hover:bg-muted/50 flex items-center justify-between gap-4 rounded-xl border p-4 transition-colors">
        <span aria-hidden className="bg-accent text-primary ring-primary/10 flex size-9 shrink-0 items-center justify-center rounded-lg ring-1">
          <Building2Icon className="size-4" />
        </span>
        <div className="flex-1">
          <Label htmlFor="f-org-creation">Qualquer conta cria empresa</Label>
          <p className="text-muted-foreground text-xs">
            Desligado (instalação própria), só um platform admin cria empresas; a equipe entra por convite.
          </p>
        </div>
        <Switch id="f-org-creation" name="org_creation_open" defaultChecked={settings.org_creation_open} />
      </div>
      <div className="bg-muted/30 hover:bg-muted/50 flex items-center justify-between gap-4 rounded-xl border p-4 transition-colors">
        <span aria-hidden className="bg-accent text-primary ring-primary/10 flex size-9 shrink-0 items-center justify-center rounded-lg ring-1">
          <KeyRoundIcon className="size-4" />
        </span>
        <div className="flex-1">
          <Label htmlFor="f-admin-mfa">Exigir MFA de platform admins</Label>
          <p className="text-muted-foreground text-xs">Recomendado em produção.</p>
        </div>
        <Switch id="f-admin-mfa" name="mfa_required_for_admins" defaultChecked={settings.mfa_required_for_admins} />
      </div>
      <div className="max-w-xs pt-2">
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
      </div>
      <div className="pt-1">
        <SubmitButton>Salvar</SubmitButton>
      </div>
    </form>
  );
}
