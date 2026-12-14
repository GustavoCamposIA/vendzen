import { z } from "zod";
import { parseMoneyToCents } from "./money";
import { rate } from "./resultados";

/**
 * Campanhas da clínica (Fase 12e, ADR 0043): origem do contato e custo por agendamento.
 * O contato ganha a campanha no primeiro toque, por trigger: UTM da captação (utm_campaign ou
 * utm_content igual ao código/utm) ou "#codigo" na mensagem do WhatsApp que abre o contato (sem outra dele nas 12 h anteriores).
 */

export const AD_CAMPAIGN_CHANNELS = {
  meta: "Meta (Facebook/Instagram)",
  google: "Google",
  tiktok: "TikTok",
  instagram: "Instagram orgânico",
  indicacao: "Indicação",
  outro: "Outro",
} as const;
export type AdCampaignChannel = keyof typeof AD_CAMPAIGN_CHANNELS;

/** "#Botox Dezembro" → "botox-dezembro" (o formato do banco: a-z, 0-9 e hífen, 2 a 30). */
export function normalizeCampaignCode(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
}

export const CAMPAIGN_CODE_RE = /^[a-z0-9][a-z0-9-]{1,29}$/;

const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), "Data inválida.");

export const campaignSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome à campanha.").max(80, "No máximo 80 caracteres."),
    code: z
      .string()
      .transform(normalizeCampaignCode)
      .refine((v) => CAMPAIGN_CODE_RE.test(v), "Use de 2 a 30 letras, números ou hífen (ex.: botox-dez)."),
    channel: z.enum(Object.keys(AD_CAMPAIGN_CHANNELS) as [AdCampaignChannel, ...AdCampaignChannel[]]).default("meta"),
    utm_campaign: z
      .string()
      .trim()
      .max(100, "No máximo 100 caracteres.")
      .optional()
      .transform((v) => (v ? v.toLowerCase() : null)),
    spend: z
      .string()
      .trim()
      .optional()
      .transform((v, ctx) => {
        if (!v) return 0;
        const cents = parseMoneyToCents(v);
        if (cents === null || cents < 0) {
          ctx.addIssue({ code: "custom", message: "Valor inválido (ex.: 1.500,00)." });
          return z.NEVER;
        }
        return cents;
      }),
    starts_on: optionalDate,
    ends_on: optionalDate,
  })
  .refine((c) => !c.starts_on || !c.ends_on || c.ends_on >= c.starts_on, { message: "O fim vem depois do começo.", path: ["ends_on"] });
export type CampaignInput = z.output<typeof campaignSchema>;

export type CampaignNumbers = {
  spendCents: number;
  contacts: number;
  bookings: number;
  attended: number;
  noShows: number;
  won: number;
  wonValueCents: number;
};

export type CampaignMetrics = {
  /** Centavos inteiros (arredondados); null sem base. */
  costPerContact: number | null;
  costPerBooking: number | null;
  costPerAttendance: number | null;
  /** Consultas ÷ contatos. */
  bookingRate: number | null;
  /** Compareceu ÷ (compareceu + faltou). */
  attendance: number | null;
  /** Valor das vendas ÷ investimento (ROAS); null sem investimento. */
  roas: number | null;
};

const per = (spend: number, n: number) => (spend > 0 && n > 0 ? Math.round(spend / n) : null);

export function campaignMetrics(c: CampaignNumbers): CampaignMetrics {
  return {
    costPerContact: per(c.spendCents, c.contacts),
    costPerBooking: per(c.spendCents, c.bookings),
    costPerAttendance: per(c.spendCents, c.attended),
    bookingRate: rate(c.bookings, c.contacts),
    attendance: rate(c.attended, c.attended + c.noShows),
    roas: c.spendCents > 0 ? c.wonValueCents / c.spendCents : null,
  };
}

/** Texto pronto do anúncio "clique para o WhatsApp": a mensagem já leva o código. */
export function campaignWhatsappText(code: string, greeting = "Olá! Vi o anúncio e quero saber mais."): string {
  return `${greeting.trim()} #${code}`;
}

/** Código no texto (o primeiro "#codigo"), igual à regra do banco (`app.campaign_from_text`). */
export function campaignCodesInText(text: string): string[] {
  return [...text.toLowerCase().matchAll(/#([a-z0-9][a-z0-9-]{1,29})/g)].map((m) => m[1]!);
}
