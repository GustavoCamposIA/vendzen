import { normalizePhone } from "@leadify/core";
import { withOrg, type Job } from "@leadify/db";
import { payloadOf, PermanentError } from "./shared";

/**
 * Enriquecimento de empresa pelo CNPJ (BrasilAPI, dados públicos da Receita).
 * 404 → registra o erro na empresa e encerra; 429/5xx/timeout → nova tentativa com backoff.
 * Só preenche o que está vazio: nunca sobrescreve o que a equipe digitou.
 */

const BASE_URL = () => process.env.BRASILAPI_URL ?? "https://brasilapi.com.br/api";

type BrasilApiCnpj = {
  razao_social?: string;
  nome_fantasia?: string;
  cnae_fiscal?: number;
  cnae_fiscal_descricao?: string;
  porte?: string;
  descricao_situacao_cadastral?: string;
  logradouro?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  municipio?: string;
  uf?: string;
  cep?: string;
  ddd_telefone_1?: string;
  email?: string | null;
  data_inicio_atividade?: string;
};

export async function enrichCompany(job: Job): Promise<void> {
  if (process.env.ENRICHMENT_DISABLED === "true") return;
  const { company_id: companyId } = payloadOf<{ company_id?: string }>(job);
  if (!job.organization_id || !companyId) throw new PermanentError("Job sem organização ou company_id.");
  const orgId = job.organization_id;

  const company = await withOrg({ orgId }, (trx, org) =>
    trx
      .selectFrom("companies")
      .select(["id", "cnpj", "name", "legal_name", "email", "phone_e164", "address"])
      .where("organization_id", "=", org)
      .where("id", "=", companyId)
      .executeTakeFirst(),
  );
  if (!company?.cnpj) return; // apagada ou CNPJ removido: nada a fazer

  const res = await fetch(`${BASE_URL()}/cnpj/v1/${company.cnpj}`, {
    headers: { Accept: "application/json", "User-Agent": "Leadify-CRM" },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 404 || res.status === 400) {
    await withOrg({ orgId }, (trx, org) =>
      trx
        .updateTable("companies")
        .set({ enrichment_error: "CNPJ não encontrado na Receita Federal.", enriched_at: new Date() })
        .where("organization_id", "=", org)
        .where("id", "=", companyId)
        .execute(),
    );
    return;
  }
  if (!res.ok) throw new Error(`BrasilAPI respondeu ${res.status}`);

  const data = (await res.json()) as BrasilApiCnpj;
  const address = (company.address ?? {}) as Record<string, unknown>;
  const hasAddress = Object.keys(address).length > 0;
  const phone = data.ddd_telefone_1 ? normalizePhone(data.ddd_telefone_1) : null;

  await withOrg({ orgId }, (trx, org) =>
    trx
      .updateTable("companies")
      .set({
        legal_name: company.legal_name ?? data.razao_social ?? null,
        email: company.email ?? (data.email ? data.email.toLowerCase() : null),
        phone_e164: company.phone_e164 ?? phone,
        cnae: data.cnae_fiscal ? `${data.cnae_fiscal} · ${data.cnae_fiscal_descricao ?? ""}`.trim() : null,
        size: data.porte ?? null,
        registration_status: data.descricao_situacao_cadastral ?? null,
        address: hasAddress
          ? JSON.stringify(address)
          : JSON.stringify({
              street: data.logradouro ?? "",
              number: data.numero ?? "",
              complement: data.complemento ?? "",
              district: data.bairro ?? "",
              city: data.municipio ?? "",
              state: data.uf ?? "",
              zip: data.cep ?? "",
            }),
        enrichment: JSON.stringify({
          source: "brasilapi",
          razao_social: data.razao_social,
          nome_fantasia: data.nome_fantasia,
          data_inicio_atividade: data.data_inicio_atividade,
        }),
        enriched_at: new Date(),
        enrichment_error: null,
      })
      .where("organization_id", "=", org)
      .where("id", "=", companyId)
      .execute(),
  );
}
