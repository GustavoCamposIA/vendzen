import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "./logger";

/**
 * E-mail do worker (Fase 8a: avisos de reunião com o convite .ics). Mesmo SMTP do app
 * (SMTP_* do ambiente; em dev, o Supabase local captura em http://127.0.0.1:54324).
 */

export type OutgoingMail = {
  to: string;
  subject: string;
  text: string;
  /** Botão opcional no fim do HTML. */
  action?: { label: string; url: string };
  replyTo?: string | null;
  ics?: { content: string; method: "REQUEST" | "CANCEL" } | null;
};

type SendFn = (mail: OutgoingMail) => Promise<void>;

let transport: Transporter | null = null;
let override: SendFn | null = null;

/** Só testes: troca o envio por uma função que guarda as mensagens. */
export function setMailForTests(fn: SendFn | null): void {
  if (process.env.NODE_ENV !== "test" && fn) throw new Error("setMailForTests só vale em testes");
  override = fn;
}

function getTransport(): Transporter {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT ?? 54325);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST ?? "127.0.0.1",
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** HTML simples a partir do texto: parágrafos por linha em branco, links clicáveis. */
export function mailHtml(text: string, action?: OutgoingMail["action"]): string {
  const linkify = (s: string) => escapeHtml(s).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => `<p>${p.split("\n").map(linkify).join("<br>")}</p>`)
    .join("\n");
  const button = action
    ? `<p><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(action.label)}</a></p>`
    : "";
  return `<div style="font-family:system-ui,sans-serif;max-width:560px;line-height:1.5">\n${paragraphs}\n${button}\n</div>`;
}

/** Envia; erro de SMTP sobe (o job tenta de novo com backoff). */
export async function sendMail(mail: OutgoingMail): Promise<void> {
  if (override) return override(mail);
  const text = mail.action ? `${mail.text}\n\n${mail.action.label}: ${mail.action.url}` : mail.text;
  try {
    await getTransport().sendMail({
      from: process.env.SMTP_FROM ?? "Vendzen <nao-responda@vendzen.local>",
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      subject: mail.subject,
      text,
      html: mailHtml(mail.text, mail.action),
      icalEvent: mail.ics ? { method: mail.ics.method, filename: "convite.ics", content: mail.ics.content } : undefined,
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "falha ao enviar e-mail");
    throw err;
  }
}
