import { LGPD_CHANNELS, LGPD_KINDS, type LgpdKind, type LgpdStatus } from "@leadify/core";
import { SelectField, TextareaField } from "@/components/form";

export const STATUS_TONE: Record<LgpdStatus, "ok" | "warn" | "error" | "muted"> = {
  aberta: "warn",
  aprovada: "muted",
  executando: "muted",
  concluida: "ok",
  recusada: "muted",
  erro: "error",
};

/** Campos do pedido (tipo, canal, descrição): usados na tela de LGPD e na página do contato. */
export function LgpdRequestFields({ defaultKind }: { defaultKind?: LgpdKind }) {
  return (
    <>
      <SelectField
        label="O que a pessoa pediu"
        name="kind"
        defaultValue={defaultKind ?? "exportar"}
        options={Object.entries(LGPD_KINDS).map(([value, label]) => ({ value, label }))}
        hint="Apagar anonimiza o contato e limpa mensagens, mídia, notas e anexos dele. As oportunidades e a auditoria ficam."
      />
      <SelectField
        label="Por onde chegou o pedido"
        name="channel"
        defaultValue="whatsapp"
        options={Object.entries(LGPD_CHANNELS).map(([value, label]) => ({ value, label }))}
      />
      <TextareaField label="Detalhes (opcional)" name="description" rows={3} maxLength={2000} hint="Ex.: o que deve ser corrigido." />
    </>
  );
}
