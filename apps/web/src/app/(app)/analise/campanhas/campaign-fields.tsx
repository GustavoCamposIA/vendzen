import { AD_CAMPAIGN_CHANNELS } from "@vendzen/core";
import { Field, SelectField } from "@/components/form";
import type { CampaignRow } from "@/server/services/campaigns";

const CHANNELS = Object.entries(AD_CAMPAIGN_CHANNELS).map(([value, label]) => ({ value, label }));

function money(cents: number) {
  return cents ? (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "";
}

/** Campos do formulário de campanha (criar e editar). */
export function CampaignFields({ c }: { c?: CampaignRow }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {c ? <input type="hidden" name="id" value={c.id} /> : null}
      <Field label="Nome" name="name" defaultValue={c?.name} maxLength={80} placeholder="Botox dezembro" />
      <Field label="Código" name="code" defaultValue={c?.code} maxLength={31} placeholder="botox-dez" hint="Vai no texto pronto do anúncio: #botox-dez" />
      <SelectField label="Canal" name="channel" options={CHANNELS} defaultValue={c?.channel ?? "meta"} />
      <Field label="Investimento (R$)" name="spend" inputMode="decimal" defaultValue={c ? money(c.spend_cents) : ""} placeholder="1.500,00" hint="Total gasto na campanha" />
      <Field label="Começo" name="starts_on" type="date" defaultValue={c?.starts_on ?? ""} />
      <Field label="Fim (opcional)" name="ends_on" type="date" defaultValue={c?.ends_on ?? ""} />
      <div className="sm:col-span-2">
        <Field
          label="utm_campaign (opcional)"
          name="utm_campaign"
          defaultValue={c?.utm_campaign ?? ""}
          maxLength={100}
          hint="Só se o link do anúncio usar um utm_campaign diferente do código. Formulários com esse UTM entram nesta campanha."
        />
      </div>
    </div>
  );
}
