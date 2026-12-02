import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react";
import { can, formatCnpj, formatPhone, isAppError, uuidSchema } from "@leadify/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/app-shell/page-header";
import { ActionForm, ConfirmSubmit, Field, SubmitButton } from "@/components/form";
import { CompanyFields } from "@/components/crm/company-fields";
import { ContactSearch } from "@/components/crm/pickers";
import { CustomFieldInputs, CustomFieldValues, LeadStatusBadge, StageBadge, TagList, money } from "@/components/crm/ui";
import { formatDateTime } from "@/lib/datetime";
import { requireOrg } from "@/server/session";
import { getCompany } from "@/server/services/companies";
import { orgPrefs } from "@/server/services/crm-common";
import {
  deleteCompanyAction,
  linkCompanyPersonAction,
  refreshCompanyAction,
  unlinkCompanyPersonAction,
  updateCompanyAction,
} from "../../actions";

export const metadata = { title: "Empresa" };

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireOrg("companies.read");
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const { company, people, leads, defs } = await getCompany(ctx, id).catch((e) => {
    if (isAppError(e) && e.code === "not_found") notFound();
    throw e;
  });
  const prefs = await orgPrefs(ctx);
  const canWrite = can(ctx.role, "companies.write");
  const address = (company.address ?? {}) as Record<string, string>;
  const addressLine = [
    [address.street, address.number].filter(Boolean).join(", "),
    address.district,
    [address.city, address.state].filter(Boolean).join("/"),
    address.zip,
  ]
    .filter(Boolean)
    .join(" · ");
  const custom = (company.custom_fields ?? {}) as Record<string, unknown>;

  return (
    <div className="grid gap-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/crm/empresas">
            <ArrowLeftIcon /> Empresas
          </Link>
        </Button>
      </div>
      <PageHeader
        title={company.name}
        description={company.cnpj ? `CNPJ ${formatCnpj(company.cnpj)}` : "Sem CNPJ"}
        actions={
          can(ctx.role, "companies.delete") ? (
            <ActionForm action={deleteCompanyAction} toastErrors>
              <input type="hidden" name="id" value={company.id} />
              <ConfirmSubmit size="sm" variant="ghost" message={`Apagar ${company.name}? Os leads continuam, sem a empresa.`}>
                <Trash2Icon /> Apagar
              </ConfirmSubmit>
            </ActionForm>
          ) : null
        }
      />
      <TagList tags={company.tags} />

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Pessoas</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {people.length ? (
                <ul className="divide-y">
                  {people.map((p) => (
                    <li key={p.link_id} className="flex items-center gap-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <Link href={`/crm/contatos/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                          {p.name}
                        </Link>
                        {p.is_primary ? <Badge variant="secondary" className="ml-2">Principal</Badge> : null}
                        <p className="text-muted-foreground text-xs">
                          {[p.role_title, p.phone_e164 ? formatPhone(p.phone_e164) : null, p.email].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      {canWrite ? (
                        <form action={unlinkCompanyPersonAction}>
                          <input type="hidden" name="id" value={company.id} />
                          <input type="hidden" name="link_id" value={p.link_id} />
                          <input type="hidden" name="contact_id" value={p.id} />
                          <Button type="submit" variant="ghost" size="icon" className="size-7" aria-label={`Desvincular ${p.name}`}>
                            <XIcon className="size-3.5" />
                          </Button>
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Ninguém vinculado.</p>
              )}
              {canWrite ? (
                <ActionForm action={linkCompanyPersonAction} className="grid gap-3 rounded-lg border p-3" toastErrors resetOnSuccess>
                  <input type="hidden" name="id" value={company.id} />
                  <ContactSearch label="Vincular contato" />
                  <Field label="Cargo" name="role_title" placeholder="Compras, sócio…" />
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="is_primary" className="size-4" /> Contato principal
                  </label>
                  <div>
                    <SubmitButton size="sm" variant="outline">
                      Vincular
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Leads</CardTitle>
            </CardHeader>
            <CardContent>
              {leads.length ? (
                <ul className="divide-y">
                  {leads.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <Link href={`/crm/leads/${l.id}`} className="font-medium underline-offset-4 hover:underline">
                        {l.title}
                      </Link>
                      <StageBadge name={l.stage_name} color={l.color} />
                      <LeadStatusBadge status={l.status} />
                      <span className="ml-auto tabular-nums">{money(l.value_cents, l.currency)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground text-sm">Nenhum lead.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Dados</CardTitle>
            </CardHeader>
            <CardContent>
              {canWrite ? (
                <ActionForm action={updateCompanyAction} className="grid gap-4">
                  <input type="hidden" name="id" value={company.id} />
                  <Field label="Nome" name="name" defaultValue={company.name} required />
                  <CompanyFields company={company} />
                  <CustomFieldInputs defs={defs} values={custom} />
                  <div>
                    <SubmitButton size="sm">Salvar</SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <CustomFieldValues defs={defs} values={custom} />
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="content-start">
          <CardHeader>
            <CardTitle>Receita Federal</CardTitle>
            <CardDescription>
              {company.enriched_at
                ? `Atualizado em ${formatDateTime(company.enriched_at, prefs.timezone)}.`
                : company.cnpj
                  ? "Consulta em andamento ou pendente."
                  : "Informe o CNPJ para buscar os dados públicos."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            {company.enrichment_error ? <p className="text-destructive">{company.enrichment_error}</p> : null}
            <dl className="grid gap-2">
              {[
                ["Razão social", company.legal_name],
                ["Situação", company.registration_status],
                ["Porte", company.size],
                ["Atividade (CNAE)", company.cnae],
                ["Endereço", addressLine],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground text-xs">{label}</dt>
                  <dd>{value || "—"}</dd>
                </div>
              ))}
            </dl>
            {canWrite && company.cnpj ? (
              <ActionForm action={refreshCompanyAction} toastErrors>
                <input type="hidden" name="id" value={company.id} />
                <SubmitButton size="sm" variant="outline" pendingLabel="Pedindo…">
                  <RefreshCwIcon /> Buscar de novo
                </SubmitButton>
              </ActionForm>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
