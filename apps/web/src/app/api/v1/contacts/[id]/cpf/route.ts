import { apiRoute } from "@/server/api";
import { revealCpf } from "@/server/services/contacts";

/** GET /api/v1/contacts/:id/cpf — revela o CPF (contacts.pii); cada leitura vai para a auditoria. */
export const GET = apiRoute<{ id: string }>({ permission: "contacts.pii" }, async ({ ctx, params }) => ({
  data: { cpf: await revealCpf(ctx, params.id) },
}));
