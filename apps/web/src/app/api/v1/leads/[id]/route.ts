import { apiRoute } from "@/server/api";
import { deleteLead, getLead, updateLead } from "@/server/services/leads";

/** GET /api/v1/leads/:id — lead, contato, empresa, linha do tempo, notas, anexos e tarefas. */
export const GET = apiRoute<{ id: string }>({ permission: "leads.read" }, async ({ ctx, params }) => {
  const l = await getLead(ctx, params.id);
  return {
    data: {
      ...l.lead,
      contact: l.contact,
      company: l.company,
      activities: l.activities,
      notes: l.notes,
      attachments: l.attachments,
      tasks: l.tasks,
    },
  };
});

/** PATCH /api/v1/leads/:id — atualização parcial (para mudar de etapa use /move). */
export const PATCH = apiRoute<{ id: string }>({ permission: "leads.write" }, async ({ ctx, params, body }) => ({
  data: await updateLead(ctx, params.id, body),
}));

/** DELETE /api/v1/leads/:id — gerente+; leva junto a linha do tempo e os anexos. */
export const DELETE = apiRoute<{ id: string }>({ permission: "leads.delete" }, async ({ ctx, params }) => {
  await deleteLead(ctx, params.id);
  return { data: { id: params.id, deleted: true } };
});
