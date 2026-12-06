import { z } from "zod";

/**
 * Integrações da plataforma (ADR 0039): o app OAuth do Google da instalação, colado pelo
 * platform admin em Admin → Integrações.
 */

/** Caminho de volta do consentimento: o mesmo que se cadastra no Google Cloud. */
export const GOOGLE_CALLBACK_PATH = "/api/agenda/google/callback";

/** Endereço de volta completo a partir do APP_URL. */
export function googleRedirectUriFor(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, "")}${GOOGLE_CALLBACK_PATH}`;
}

/** Formato do "ID do cliente" de um app da Web do Google. */
export const GOOGLE_CLIENT_ID_RE = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

export const googleIntegrationSchema = z.object({
  client_id: z
    .string()
    .trim()
    .regex(GOOGLE_CLIENT_ID_RE, "Cole o ID do cliente inteiro, terminado em .apps.googleusercontent.com."),
  client_secret: z
    .string()
    .trim()
    .min(10, "Cole a chave secreta do cliente inteira.")
    .max(200, "Chave secreta longa demais.")
    .regex(/^\S+$/, "A chave secreta não tem espaços."),
});

export type GoogleIntegrationInput = z.infer<typeof googleIntegrationSchema>;

/** Últimos 4 do segredo, para a tela mostrar qual está salvo. */
export function secretLast4(secret: string): string {
  return secret.trim().slice(-4);
}

export type GoogleCheckResult = { ok: true } | { ok: false; reason: "recusada" | "indisponivel"; message: string };

export type GoogleSaveDecision = { save: false; message: string } | { save: true; checked: boolean; message: string };

/**
 * Salvar depois do teste com o Google: recusada não grava; Google fora do ar grava com aviso
 * (a pessoa não fica presa por uma queda do Google).
 */
export function googleSaveDecision(check: GoogleCheckResult): GoogleSaveDecision {
  if (check.ok) return { save: true, checked: true, message: "Google configurado. Já dá para conectar as agendas." };
  if (check.reason === "indisponivel") {
    return { save: true, checked: false, message: `Salvo, mas não deu para testar agora (${check.message}) Teste de novo daqui a pouco.` };
  }
  return { save: false, message: check.message };
}
