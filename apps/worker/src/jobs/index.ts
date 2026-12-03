import type { Job } from "@leadify/db";
import { enrichCompany } from "./company-enrich";
import { importContacts } from "./contacts-import";
import { distributeConversations } from "./distribute";
import { cleanupMedia } from "./media-cleanup";
import { fetchMedia, processChannelEvent, sendMessage } from "./whatsapp";

export { PermanentError, RescheduleError, payloadOf } from "./shared";

export type JobHandler = (job: Job) => Promise<void>;

/** Registro de tipos de job. */
export const HANDLERS: Record<string, JobHandler> = {
  "contacts.import": importContacts,
  "company.enrich_cnpj": enrichCompany,
  "channel.event": processChannelEvent,
  "message.send": sendMessage,
  "message.fetch_media": fetchMedia,
  "conversation.distribute": distributeConversations,
  "media.cleanup": cleanupMedia,
};
