import type { Job } from "@leadify/db";
import { enrichCompany } from "./company-enrich";
import { importContacts } from "./contacts-import";

export { PermanentError, payloadOf } from "./shared";

export type JobHandler = (job: Job) => Promise<void>;

/** Registro de tipos de job. A Fase 3 acrescenta envio de mensagens, mídia e webhooks. */
export const HANDLERS: Record<string, JobHandler> = {
  "contacts.import": importContacts,
  "company.enrich_cnpj": enrichCompany,
};
