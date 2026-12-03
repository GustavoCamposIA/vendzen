"use client";

import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { CHANNEL_STATUS_LABELS } from "@vendzen/core";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Field, SelectField } from "@/components/form";
import { channelQrAction } from "@/app/(app)/canais/actions";
import type { ChannelEntryOptions } from "@/server/services/channels";

const STATUS_TONE: Record<string, string> = {
  working: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  scan_qr_code: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  starting: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  unreachable: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  stopped: "bg-muted text-muted-foreground",
};

export function ChannelStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={`border-transparent ${STATUS_TONE[status] ?? ""}`}>
      {CHANNEL_STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

/**
 * QR para parear. Pergunta ao servidor a cada 15 s (o WhatsApp troca o QR) enquanto a
 * conexão aguarda leitura; o status novo também chega pelo tempo real.
 */
export function ChannelQr({ channelId, status }: { channelId: string; status: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const waiting = status === "scan_qr_code" || status === "starting";

  useEffect(() => {
    if (!waiting) return;
    let alive = true;
    const load = async () => {
      const res = await channelQrAction(channelId);
      if (!alive) return;
      setLoading(false);
      setError(res.ok ? null : (res.error ?? "Não foi possível buscar o QR."));
      setQr(res.ok ? (res.qr ?? null) : null);
    };
    void load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [channelId, waiting]);

  if (!waiting) return null;
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border p-4 text-center">
      {qr ? (
        // eslint-disable-next-line @next/next/no-img-element -- data URL gerada pelo servidor
        <img src={qr} alt="QR para conectar o WhatsApp" width={240} height={240} className="rounded bg-white p-2" />
      ) : (
        <div className="text-muted-foreground flex h-[240px] w-[240px] items-center justify-center gap-2 text-sm">
          {loading || status === "starting" ? (
            <>
              <Loader2Icon className="animate-spin" aria-hidden /> Preparando o QR…
            </>
          ) : (
            (error ?? "Aguardando o QR…")
          )}
        </div>
      )}
      <p className="text-muted-foreground max-w-xs text-sm">
        No celular: WhatsApp → <strong>Dispositivos conectados</strong> → <strong>Conectar dispositivo</strong> e aponte para o
        QR.
      </p>
      {error && qr === null && !loading ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Nome + funil/etapa de entrada (o lead nasce ali quando chega conversa nova). */
export function ChannelFields({
  options,
  initial,
  sectors = [],
}: {
  options: ChannelEntryOptions;
  initial?: {
    name: string;
    entry_pipeline_id: string | null;
    entry_stage_id: string | null;
    create_lead_on_new_conversation: boolean;
    default_sector_id?: string | null;
  };
  sectors?: { id: string; name: string }[];
}) {
  const [pipeline, setPipeline] = useState(initial?.entry_pipeline_id ?? options[0]?.id ?? "");
  const [createLead, setCreateLead] = useState(initial?.create_lead_on_new_conversation ?? true);
  const stages = options.find((p) => p.id === pipeline)?.stages ?? [];
  return (
    <>
      <Field label="Nome" name="name" defaultValue={initial?.name ?? ""} placeholder="Ex.: Recepção" required maxLength={80} />
      {sectors.length ? (
        <SelectField
          label="Setor de entrada"
          name="default_sector_id"
          defaultValue={initial?.default_sector_id ?? ""}
          placeholder="Nenhum (fila geral)"
          options={sectors.map((s) => ({ value: s.id, label: s.name }))}
          hint="Conversas novas deste número entram na fila deste setor."
        />
      ) : null}
      <div className="flex items-center gap-2">
        <Checkbox
          id="f-create-lead"
          name="create_lead_on_new_conversation"
          checked={createLead}
          onCheckedChange={(v) => setCreateLead(v === true)}
        />
        <Label htmlFor="f-create-lead">Criar lead quando chegar conversa nova</Label>
      </div>
      {createLead ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Funil"
            name="entry_pipeline_id"
            value={pipeline}
            onChange={(e) => setPipeline(e.target.value)}
            options={options.map((p) => ({ value: p.id, label: p.name }))}
          />
          <SelectField
            key={pipeline}
            label="Etapa de entrada"
            name="entry_stage_id"
            defaultValue={initial?.entry_pipeline_id === pipeline ? (initial?.entry_stage_id ?? undefined) : stages[0]?.id}
            options={stages.map((s) => ({ value: s.id, label: s.name }))}
          />
        </div>
      ) : null}
    </>
  );
}
