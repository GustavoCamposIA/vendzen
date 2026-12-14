import type { Job } from "@vendzen/db";
import { runAgentTurn } from "./agent";
import { checkCredential, cleanupTraces } from "./ai-maintenance";
import { remindBooking, syncBooking } from "./booking";
import { cleanupAutomations, dispatchAutomation, resumeAutomation, sweepAutomations } from "./automation";
import { processCapture } from "./capture";
import { enrichCompany } from "./company-enrich";
import { runFollowupStep, sweepFollowups } from "./followup";
import { importContacts } from "./contacts-import";
import { deriveMedia, indexKnowledgeSource } from "./knowledge";
import { cleanupLgpdExports, eraseContactJob, exportContactJob } from "./lgpd";
import { distributeConversations } from "./distribute";
import { cleanupMedia } from "./media-cleanup";
import { cleanupNotifications, noticeUnclaimedHandoff, sweepNotifications } from "./notifications";
import { analyzeConversation } from "./sentiment";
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
  "agent.turn": runAgentTurn,
  "ai.credential_check": checkCredential,
  "ai.trace_cleanup": cleanupTraces,
  "knowledge.index": indexKnowledgeSource,
  "media.derive": deriveMedia,
  "capture.process": processCapture,
  "automation.dispatch": dispatchAutomation,
  "automation.run": resumeAutomation,
  "automation.sweep": sweepAutomations,
  "automation.cleanup": cleanupAutomations,
  "lgpd.erase": eraseContactJob,
  "lgpd.export": exportContactJob,
  "lgpd.cleanup": cleanupLgpdExports,
  "booking.sync": syncBooking,
  "booking.remind": remindBooking,
  "notification.handoff": noticeUnclaimedHandoff,
  "notification.sweep": sweepNotifications,
  "notification.cleanup": cleanupNotifications,
  "followup.step": runFollowupStep,
  "followup.sweep": sweepFollowups,
  "conversation.analyze": analyzeConversation,
};
