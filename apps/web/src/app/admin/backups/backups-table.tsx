"use client";

import { useState } from "react";
import { ArchiveIcon, Trash2Icon } from "lucide-react";
import {
  BACKUP_KIND_LABELS,
  formatBytes,
  selectionFreesBytes,
  type BackupEntry,
  type BackupKind,
} from "@vendzen/core";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requestBackupsAction } from "../actions";

export type BackupRow = BackupEntry & {
  whenLabel: string;
  label: string;
  protectedReason: string | null;
  twins: BackupKind[];
  openKind: "apagar" | "guardar" | null;
  deleteBlocked: string | null;
  keepBlocked: string | null;
};

const FORM_ID = "backups-apagar";
const KIND_VARIANT: Record<BackupKind, "secondary" | "outline" | "success"> = {
  daily: "secondary",
  weekly: "outline",
  kept: "success",
};

/**
 * Lista com seleção para apagar (um pedido por backup) e "Guardar" em cada linha. As regras vêm do
 * servidor (`deleteBlocked`/`keepBlocked`); a action revalida tudo. Quem foi pedido fica travado e
 * sai da seleção sozinho (sem remontar: o aviso de sucesso do formulário precisa continuar vivo).
 */
export function BackupsTable({ rows, canAct }: { rows: BackupRow[]; canAct: boolean }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const selectable = new Set(
    rows.filter((r) => canAct && r.deleteBlocked === null).map((r) => r.path),
  );
  const selected = new Set([...picked].filter((p) => selectable.has(p)));
  const toggle = (path: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  const frees = selectionFreesBytes(selected, rows);
  const chosen = rows.filter((r) => selected.has(r.path));
  const confirm = [
    chosen.length === 1 ? "Apagar este backup?" : `Apagar estes ${chosen.length} backups?`,
    chosen.map((r) => `• ${r.label}`).join("\n"),
    `Libera cerca de ${formatBytes(frees)} no disco.`,
    "Não dá para desfazer.",
  ].join("\n\n");

  return (
    <div className="grid gap-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10">
              <span className="sr-only">Selecionar</span>
            </TableHead>
            <TableHead>Feito em</TableHead>
            <TableHead>Tipo</TableHead>
            <TableHead className="text-right">Tamanho</TableHead>
            <TableHead className="text-right">Libera se apagar</TableHead>
            <TableHead>Situação</TableHead>
            <TableHead>
              <span className="sr-only">Ações</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const shares = r.twins.length > 0 && r.freesBytes < r.sizeBytes / 2;
            return (
              <TableRow key={r.path} data-state={selected.has(r.path) ? "selected" : undefined}>
                <TableCell>
                  <input
                    type="checkbox"
                    form={FORM_ID}
                    name="backup"
                    value={r.path}
                    checked={selected.has(r.path)}
                    onChange={(e) => toggle(r.path, e.target.checked)}
                    disabled={!selectable.has(r.path)}
                    aria-label={`Selecionar ${r.label}`}
                    title={r.deleteBlocked ?? undefined}
                    className="accent-primary size-4"
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap">{r.whenLabel}</TableCell>
                <TableCell>
                  <Badge variant={KIND_VARIANT[r.kind]}>{BACKUP_KIND_LABELS[r.kind]}</Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatBytes(r.sizeBytes)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatBytes(r.freesBytes)}
                </TableCell>
                <TableCell className="max-w-xs text-xs whitespace-normal">
                  <div className="flex flex-wrap gap-1">
                    {r.openKind ? (
                      <Badge variant="info">
                        Na fila: {r.openKind === "apagar" ? "apagar" : "guardar"}
                      </Badge>
                    ) : null}
                    {!r.complete ? <Badge variant="warning">Incompleto</Badge> : null}
                    {r.protectedReason ? <Badge variant="outline">Fica sempre</Badge> : null}
                  </div>
                  {r.protectedReason ? (
                    <p className="text-muted-foreground mt-1">{r.protectedReason}</p>
                  ) : null}
                  {shares ? (
                    <p className="text-muted-foreground mt-1">
                      Mesma cópia do{" "}
                      {r.twins.map((k) => BACKUP_KIND_LABELS[k].toLowerCase()).join(" e do ")} deste
                      horário: apagar só um não libera espaço.
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="text-right">
                  {r.kind !== "kept" ? (
                    <ActionForm action={requestBackupsAction} toastErrors>
                      <input type="hidden" name="kind" value="guardar" />
                      <input type="hidden" name="backup" value={r.path} />
                      <SubmitButton
                        size="sm"
                        variant="outline"
                        pendingLabel="Pedindo…"
                        disabled={!canAct || r.keepBlocked !== null}
                        title={r.keepBlocked ?? "Tira da rotação: fica até você apagar."}
                        aria-label={`Guardar ${r.label}`}
                      >
                        <ArchiveIcon aria-hidden /> Guardar
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <ActionForm
        id={FORM_ID}
        action={requestBackupsAction}
        toastErrors
        className="flex flex-wrap items-center gap-3"
      >
        <input type="hidden" name="kind" value="apagar" />
        <ConfirmSubmit
          variant="destructive"
          disabled={!canAct || chosen.length === 0}
          message={confirm}
        >
          <Trash2Icon aria-hidden />{" "}
          {chosen.length === 0
            ? "Apagar selecionados"
            : `Apagar ${chosen.length} selecionado${chosen.length === 1 ? "" : "s"}`}
        </ConfirmSubmit>
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {chosen.length === 0
            ? "Marque os backups que quer apagar."
            : `Libera cerca de ${formatBytes(frees)} no disco.`}
        </p>
      </ActionForm>
    </div>
  );
}
