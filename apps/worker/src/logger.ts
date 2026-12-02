import pino from "pino";

/** Logger do worker. Nunca logue PII: use `scrub` em mensagens livres. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "worker" },
  redact: { paths: ["*.cpf", "*.email", "*.phone", "*.token"], censor: "[redacted]" },
});

const PII_PATTERNS: Array<[RegExp, string]> = [
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[cpf]"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]"],
  [/\+?\d{2}\s?\(?\d{2}\)?\s?9?\d{4}-?\d{4}/g, "[telefone]"],
];

export function scrub(text: string): string {
  return PII_PATTERNS.reduce((acc, [re, rep]) => acc.replace(re, rep), text);
}
