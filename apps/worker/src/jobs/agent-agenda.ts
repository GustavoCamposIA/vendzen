import type { ToolExecution } from "@vendzen/ai";
import { computeSlots, formatBookingWhen, formatSlotsForAgent, isSlotFree, localDateTimeToUtc, type BusyInterval } from "@vendzen/core";
import { decryptPii } from "@vendzen/core/pii";
import { eventTypeSlotInputs, loadEventType, lockAgenda, type LoadedEventType, type Tx } from "@vendzen/db";
import { googleClient, integrationSecretKeys } from "../integrations";
import { logger } from "../logger";
import { manageUrlFor } from "./booking";

/**
 * Agenda no turno do agente (Fase 8b, ADR 0033): o tipo de reunião da versão publicada vira as
 * ferramentas `ver_horarios` e `agendar_reuniao`. A regra dos horários é a mesma da página
 * pública (`computeSlots` sobre o que `@vendzen/db` carrega); marcar trava a agenda de quem
 * atende e confere o horário de novo. A reunião nasce com o contato da conversa e
 * `source='ai_agent'`; Google, e-mail e lembretes saem pelo `booking.sync`, como na página.
 */

/** O agente oferece no máximo esta janela (o tipo pode permitir mais). */
const AGENT_WINDOW_DAYS = 30;
const GOOGLE_TIMEOUT_MS = 4000;

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export type AgentBooking = {
  typeId: string;
  typeName: string;
  durationMinutes: number;
  hostName: string;
  pageUrl: string;
  upcoming: { title: string; when: string; manageUrl: string | null }[];
};

/** Tipo de reunião da versão, se ainda ativo, e as reuniões futuras do contato (para o contexto). */
export async function agentBookingSetup(trx: Tx, org: string, typeId: string | null, contactId: string, timeZone: string): Promise<AgentBooking | null> {
  if (!typeId) return null;
  const t = await loadEventType(trx, org, { id: typeId });
  if (!t || t.status !== "ativo") return null;
  const orgRow = await trx.selectFrom("organizations").select(["slug", "name"]).where("id", "=", org).executeTakeFirstOrThrow();
  const upcoming = await trx
    .selectFrom("bookings")
    .select(["id", "title", "starts_at"])
    .where("organization_id", "=", org)
    .where("contact_id", "=", contactId)
    .where("status", "=", "agendada")
    .where("starts_at", ">", new Date())
    .orderBy("starts_at")
    .limit(3)
    .execute();
  return {
    typeId: t.id,
    typeName: t.name,
    durationMinutes: t.duration_minutes,
    hostName: t.host_name || orgRow.name,
    pageUrl: `${appUrl()}/agendar/${orgRow.slug}/${t.slug}`,
    upcoming: upcoming.map((b) => ({ title: b.title, when: formatBookingWhen(new Date(b.starts_at), timeZone), manageUrl: manageUrlFor(b.id) })),
  };
}

/** Ocupado no Google de quem atende; se falhar, valem só as reuniões do Vendzen. */
async function googleBusy(t: LoadedEventType, from: Date, to: Date): Promise<BusyInterval[]> {
  const google = await googleClient().catch(() => null);
  if (!google || t.conn_status !== "ativa" || !t.refresh_token_enc) return [];
  try {
    const work = (async () => {
      const token = await google.refresh(decryptPii(integrationSecretKeys(), t.refresh_token_enc!));
      return google.freeBusy(token.accessToken, from, to);
    })();
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("tempo esgotado")), GOOGLE_TIMEOUT_MS));
    return await Promise.race([work, timeout]);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "livre/ocupado do Google falhou no agente; usando só as reuniões do Vendzen");
    return [];
  }
}

const inputsFor = (trx: Tx, org: string, t: LoadedEventType, now: Date) =>
  eventTypeSlotInputs(trx, org, t, { now, maxWindowDays: AGENT_WINDOW_DAYS, googleBusy });

async function activeType(trx: Tx, org: string, typeId: string) {
  const t = await loadEventType(trx, org, { id: typeId });
  return t && t.status === "ativo" ? t : null;
}

/** ver_horarios: os próximos livres (a partir de uma data, se o cliente pediu). */
export async function seeSlots(trx: Tx, org: string, typeId: string, timeZone: string, fromDate: string | null): Promise<ToolExecution> {
  const t = await activeType(trx, org, typeId);
  if (!t) return { content: "Este tipo de reunião não está aceitando agendamentos agora. Passe para a equipe.", isError: true };
  const now = new Date();
  const inputs = await inputsFor(trx, org, t, now);
  const from = fromDate ? localDateTimeToUtc(fromDate, "00:00", timeZone) : null;
  if (fromDate && !from) return { content: "Data inválida. Use AAAA-MM-DD.", isError: true };
  const slots = computeSlots({ ...inputs, from: from && from > now ? from : now });
  const head = `Horários livres de "${t.name}" (${t.duration_minutes} min), no fuso ${timeZone}:`;
  if (!slots.length) {
    return { content: `${head}\nNenhum horário livre${fromDate ? " a partir dessa data" : " nos próximos dias"}. Ofereça o link da agenda ou passe para a equipe.` };
  }
  return { content: `${head}\n${formatSlotsForAgent(slots, timeZone)}\nPara marcar, use em agendar_reuniao o código depois do "=".` };
}

/** agendar_reuniao: confere de novo e grava; horário tomado → devolve os próximos livres. */
export async function bookForContact(
  trx: Tx,
  org: string,
  input: { typeId: string; contactId: string; timeZone: string; start: string; name: string; email: string | null },
): Promise<ToolExecution> {
  const t = await activeType(trx, org, input.typeId);
  if (!t) return { content: "Este tipo de reunião não está aceitando agendamentos agora. Passe para a equipe.", isError: true };
  const contact = await trx
    .selectFrom("contacts")
    .select(["id", "email", "phone_e164"])
    .where("organization_id", "=", org)
    .where("id", "=", input.contactId)
    .executeTakeFirstOrThrow();

  await lockAgenda(trx, t.owner_user_id);
  const already = await trx
    .selectFrom("bookings")
    .select(["id", "starts_at"])
    .where("organization_id", "=", org)
    .where("contact_id", "=", contact.id)
    .where("event_type_id", "=", t.id)
    .where("status", "=", "agendada")
    .where("starts_at", ">", new Date())
    .executeTakeFirst();
  if (already) {
    return {
      content: `O cliente já tem "${t.name}" marcada para ${formatBookingWhen(new Date(already.starts_at), input.timeZone)}. Não marque outra: para mudar, ele usa o link de remarcar (${manageUrlFor(already.id)}).`,
      isError: true,
    };
  }

  const start = new Date(input.start);
  const now = new Date();
  const inputs = await inputsFor(trx, org, t, now);
  if (!isSlotFree(start, inputs)) {
    const next = computeSlots(inputs);
    return {
      content: `Esse horário não está livre (ou acabou de ser ocupado). Próximos livres:\n${formatSlotsForAgent(next, input.timeZone, { maxDays: 2, perDay: 4 })}\nOfereça outro ao cliente.`,
      isError: true,
    };
  }

  const email = input.email ?? contact.email ?? null;
  const row = await trx
    .insertInto("bookings")
    .values({
      organization_id: org,
      event_type_id: t.id,
      contact_id: contact.id,
      starts_at: start,
      ends_at: new Date(start.getTime() + t.duration_minutes * 60_000),
      invitee_name: input.name,
      invitee_email: email,
      invitee_phone: contact.phone_e164,
      invitee_timezone: input.timeZone,
      answers: "{}",
      title: t.name,
      location_kind: t.location_kind,
      location_value: t.location_value,
      source: "ai_agent",
    })
    .returning(["id"])
    .executeTakeFirstOrThrow();
  // O e-mail que o cliente deu fica no contato, se ele ainda não tinha.
  if (input.email && !contact.email) {
    await trx.updateTable("contacts").set({ email: input.email }).where("organization_id", "=", org).where("id", "=", contact.id).execute();
  }
  return {
    content: `Reunião marcada (código ${row.id}): "${t.name}" para ${formatBookingWhen(start, input.timeZone)}. Em instantes o cliente recebe a confirmação com o link${email ? " por e-mail e" : ""} aqui no WhatsApp. Confirme o dia e o horário em uma frase, sem inventar link.`,
  };
}
