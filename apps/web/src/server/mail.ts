import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

let transport: Transporter | null = null;

function getTransport(): Transporter {
  if (!transport) {
    const e = env();
    transport = nodemailer.createTransport({
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_PORT === 465,
      auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

type Mail = { to: string; subject: string; paragraphs: string[]; action?: { label: string; url: string } };

/** E-mail transacional simples (texto + HTML). Retorna false se o envio falhar. */
export async function sendMail(mail: Mail): Promise<boolean> {
  const text = [...mail.paragraphs, mail.action ? `${mail.action.label}: ${mail.action.url}` : ""]
    .filter(Boolean)
    .join("\n\n");
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px">
  <h2 style="margin:0 0 16px">Vendzen</h2>
  ${mail.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}
  ${mail.action ? `<p><a href="${escapeHtml(mail.action.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(mail.action.label)}</a></p>` : ""}
</div>`;
  try {
    await getTransport().sendMail({ from: env().SMTP_FROM, to: mail.to, subject: mail.subject, text, html });
    return true;
  } catch (err) {
    logger.error({ err: (err as Error).message, subject: mail.subject }, "falha ao enviar e-mail");
    return false;
  }
}
