import { apiRoute } from "@/server/api";
import { getContact, updateContact } from "@/server/services/contacts";

/** GET /api/v1/contacts/:id — contato, telefones, empresas e leads (tarefas: GET /tasks?contact_id=). O CPF nunca vem aqui (ver /cpf). */
export const GET = apiRoute<{ id: string }>({ permission: "contacts.read" }, async ({ ctx, params }) => {
  const c = await getContact(ctx, params.id);
  return {
    data: { ...c.contact, hasCpf: c.hasCpf, phones: c.phones, companies: c.companies, leads: c.leads },
  };
});

/** PATCH /api/v1/contacts/:id — atualização parcial (cpf: null remove o CPF). */
export const PATCH = apiRoute<{ id: string }>({ permission: "contacts.write" }, async ({ ctx, params, body }) => ({
  data: await updateContact(ctx, params.id, body),
}));
