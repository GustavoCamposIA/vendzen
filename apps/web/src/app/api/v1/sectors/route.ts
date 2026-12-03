import { apiRoute } from "@/server/api";
import { createSector, listSectors } from "@/server/services/sectors";

/** GET /api/v1/sectors — setores ativos com os membros (para transferir e filtrar). */
export const GET = apiRoute({ permission: "inbox.read" }, async ({ ctx }) => ({ data: await listSectors(ctx) }));

/** POST /api/v1/sectors — { name, round_robin? } (gerente). */
export const POST = apiRoute({ permission: "sectors.manage", idempotent: true }, async ({ ctx, body }) => ({
  data: await createSector(ctx, body),
  status: 201,
}));
