import "server-only";
import pino from "pino";

/**
 * Logger central. Nunca use console.log no app.
 * PII (CPF, e-mail, telefone, tokens) é redigida pelos caminhos abaixo e pelo `scrub`.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "web" },
  redact: {
    paths: [
      "*.password",
      "*.token",
      "*.access_token",
      "*.refresh_token",
      "*.authorization",
      "*.cpf",
      "*.email",
      "*.phone",
      "req.headers.cookie",
      "req.headers.authorization",
    ],
    censor: "[redacted]",
  },
});

const PII_PATTERNS: Array<[RegExp, string]> = [
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[cpf]"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]"],
  [/\+?\d{2}\s?\(?\d{2}\)?\s?9?\d{4}-?\d{4}/g, "[telefone]"],
  [/tok_[A-Za-z0-9]{8}_[A-Za-z0-9_-]+/g, "[api-token]"],
];

/** Remove PII de textos livres (mensagens de erro, payloads) antes de logar/enviar ao Sentry. */
export function scrub(text: string): string {
  return PII_PATTERNS.reduce((acc, [re, rep]) => acc.replace(re, rep), text);
}
