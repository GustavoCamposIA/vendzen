"use client";

import { RefreshCwIcon, DownloadIcon } from "lucide-react";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { requestUpdateAction } from "../actions";

/** "Verificar agora" e "Atualizar agora" (com confirmação). A action revalida as mesmas regras. */
export function UpdateButtons({
  canCheck,
  canUpdate,
  checkBlocked,
  updateBlocked,
  touchesDb,
}: {
  canCheck: boolean;
  canUpdate: boolean;
  checkBlocked: string | null;
  updateBlocked: string | null;
  touchesDb: boolean | null;
}) {
  const confirm = [
    "Atualizar o Vendzen agora?",
    "Antes de tudo o sistema faz um backup. Na última etapa o app reinicia e fica fora do ar por 1 a 2 minutos (conversas e mensagens que chegarem nesse tempo entram depois).",
    touchesDb ? "Esta versão muda o banco de dados." : "",
    "Se a versão nova não subir, ele volta para a atual sozinho.",
  ]
    .filter(Boolean)
    .join("\n\n");

  return (
    <div className="flex flex-wrap items-start gap-2">
      <ActionForm action={requestUpdateAction} toastErrors>
        <input type="hidden" name="kind" value="verificar" />
        <SubmitButton variant="outline" disabled={!canCheck} pendingLabel="Pedindo…" title={checkBlocked ?? undefined}>
          <RefreshCwIcon aria-hidden /> Verificar agora
        </SubmitButton>
      </ActionForm>
      <ActionForm action={requestUpdateAction} toastErrors>
        <input type="hidden" name="kind" value="atualizar" />
        <ConfirmSubmit disabled={!canUpdate} message={confirm} title={updateBlocked ?? undefined}>
          <DownloadIcon aria-hidden /> Atualizar agora
        </ConfirmSubmit>
      </ActionForm>
    </div>
  );
}
