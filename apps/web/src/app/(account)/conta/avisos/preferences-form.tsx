"use client";

import { useActionState, useEffect, useState } from "react";
import { NOTIFICATION_KIND_LABELS, type NotificationKind, type NotificationPreferences } from "@vendzen/core";
import { FormError, SubmitButton, useActionToast } from "@/components/form";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/action-state";
import { saveNotificationPreferencesAction } from "../../actions";

type Permission = "default" | "granted" | "denied" | "unsupported";

export function PreferencesForm({ kinds, prefs }: { kinds: NotificationKind[]; prefs: NotificationPreferences }) {
  const [state, action] = useActionState(saveNotificationPreferencesAction, initialActionState);
  useActionToast(state);
  const [permission, setPermission] = useState<Permission>("default");
  useEffect(() => {
    // Lê a permissão do navegador depois de montar (no servidor ela não existe).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  return (
    <form action={action} className="grid gap-6" noValidate>
      <FormError state={state} />
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Tipos de aviso</legend>
        {kinds.map((k) => (
          <label key={k} className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="receive" value={k} defaultChecked={!prefs.muted_kinds.includes(k)} className="accent-primary size-4" />
            {NOTIFICATION_KIND_LABELS[k]}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Com o Vendzen aberto</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="sound" defaultChecked={prefs.sound} className="accent-primary size-4" />
          Tocar um som curto quando chegar aviso
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="browser" defaultChecked={prefs.browser} className="accent-primary size-4" />
          Mostrar o aviso do navegador quando a aba estiver em segundo plano
        </label>
        {permission === "default" && (
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => void Notification.requestPermission().then((p) => setPermission(p))}>
              Permitir avisos neste navegador
            </Button>
          </div>
        )}
        {permission === "denied" && (
          <p className="text-muted-foreground text-sm">Este navegador bloqueou os avisos do Vendzen. Libere nas configurações do site (o cadeado ao lado do endereço).</p>
        )}
        {permission === "unsupported" && <p className="text-muted-foreground text-sm">Este navegador não mostra avisos.</p>}
        {permission === "granted" && <p className="text-muted-foreground text-sm">O navegador já permite os avisos do Vendzen.</p>}
      </fieldset>
      <div>
        <SubmitButton>Salvar</SubmitButton>
      </div>
    </form>
  );
}
