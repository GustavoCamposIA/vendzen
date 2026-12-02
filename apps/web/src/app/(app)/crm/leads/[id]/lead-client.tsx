"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DownloadIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionForm, SelectField, SubmitButton, TextareaField } from "@/components/form";
import { attachmentUrlAction, moveLeadFormAction } from "../../actions";

type Stage = { id: string; name: string; is_lost: boolean; is_won: boolean };

/** Troca de etapa na página do lead; etapa de perda pede o motivo. */
export function StageForm({
  leadId,
  stageId,
  stages,
  lossReasons,
  disabled,
}: {
  leadId: string;
  stageId: string;
  stages: Stage[];
  lossReasons: Array<{ id: string; name: string }>;
  disabled: boolean;
}) {
  const [selected, setSelected] = useState(stageId);
  const target = stages.find((s) => s.id === selected);
  const needsReason = Boolean(target?.is_lost) && selected !== stageId;
  return (
    <ActionForm action={moveLeadFormAction} className="grid gap-3">
      <input type="hidden" name="id" value={leadId} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <SelectField
            label="Etapa"
            name="stage_id"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={disabled}
            options={stages.map((s) => ({ value: s.id, label: s.name }))}
          />
        </div>
        {!disabled && selected !== stageId && !needsReason ? <SubmitButton size="sm">Mover</SubmitButton> : null}
      </div>
      {needsReason ? (
        <div className="grid gap-3 rounded-lg border p-3">
          <SelectField
            label="Motivo da perda"
            name="lost_reason_id"
            required
            placeholder="Escolha…"
            options={lossReasons.map((r) => ({ value: r.id, label: r.name }))}
          />
          <TextareaField label="Observação (opcional)" name="lost_reason_note" maxLength={500} />
          <div>
            <SubmitButton size="sm">Confirmar perda</SubmitButton>
          </div>
        </div>
      ) : null}
    </ActionForm>
  );
}

/** Baixa um anexo por URL assinada de curta duração (a permissão é checada no servidor). */
export function AttachmentLink({ id, name }: { id: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="link"
      className="h-auto p-0"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await attachmentUrlAction(id);
          if (r.ok && r.url) window.location.assign(r.url);
          else toast.error(r.error ?? "Arquivo indisponível.");
        })
      }
    >
      {pending ? <Loader2Icon className="animate-spin" aria-hidden /> : <DownloadIcon aria-hidden />}
      {name}
    </Button>
  );
}
