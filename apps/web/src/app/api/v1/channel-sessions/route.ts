import { apiRoute } from "@/server/api";
import { listChannels } from "@/server/services/channels";

/** GET /api/v1/channel-sessions — números de WhatsApp da organização e o status de cada um (admin). */
export const GET = apiRoute({ permission: "channels.manage" }, async ({ ctx }) => ({
  data: await listChannels(ctx),
}));
