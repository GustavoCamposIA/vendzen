import Link from "next/link";
import { PlusIcon, UploadIcon } from "lucide-react";
import { can, formatPhone } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app-shell/page-header";
import { Field, FormDialog, SELECT_CLASS, SelectField } from "@/components/form";
import { CustomFieldInputs, EmptyState, TagList } from "@/components/crm/ui";
import { FILTER_BAR_CLASS, Initials, TableCard } from "@/components/surfaces";
import { requireOrg } from "@/server/session";
import { listContacts } from "@/server/services/contacts";
import { listCustomFieldDefs, listMemberOptions, listTagCatalog, orgPrefs } from "@/server/services/crm-common";
import { createContactAction } from "../actions";

export const metadata = { title: "Contatos" };

type Search = { q?: string; tag?: string; owner?: string; cursor?: string };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ctx } = await requireOrg("contacts.read");
  const sp = await searchParams;
  const filters = { q: sp.q || undefined, tag: sp.tag || undefined, owner: sp.owner || undefined, cursor: sp.cursor };
  const [result, tags, members, defs, prefs] = await Promise.all([
    listContacts(ctx, { ...filters, limit: 50 }).catch(() => ({ items: [], nextCursor: null })),
    listTagCatalog(ctx),
    listMemberOptions(ctx),
    listCustomFieldDefs(ctx, "contact"),
    orgPrefs(ctx),
  ]);
  const seesAll = ctx.role !== "agent" || prefs.agents_see_all; // espelha app.crm_full_org_ids (ADR 0009)
  const canWrite = can(ctx.role, "contacts.write");
  const canAssign = can(ctx.role, "leads.assign");
  const tagColors = Object.fromEntries(tags.map((t) => [t.name, t.color]));
  const filtered = Boolean(filters.q || filters.tag || filters.owner);
  const nextHref = result.nextCursor
    ? `/crm/contatos?${new URLSearchParams({ ...(filters.q ? { q: filters.q } : {}), ...(filters.tag ? { tag: filters.tag } : {}), ...(filters.owner ? { owner: filters.owner } : {}), cursor: result.nextCursor })}`
    : null;

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Contatos"
        description={
          seesAll
            ? "Pessoas com quem sua equipe conversa."
            : "Pessoas com quem sua equipe conversa. Você vê a sua carteira e os contatos sem responsável."
        }
        actions={
          <>
            {can(ctx.role, "contacts.import") ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/crm/contatos/importar">
                  <UploadIcon /> Importar
                </Link>
              </Button>
            ) : null}
            {canWrite ? (
              <FormDialog
                action={createContactAction}
                title="Novo contato"
                trigger={
                  <>
                    <PlusIcon /> Novo contato
                  </>
                }
                triggerSize="sm"
                submitLabel="Criar"
                wide
              >
                <Field label="Nome" name="name" required />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Telefone (WhatsApp)" name="phone" inputMode="tel" placeholder="(11) 98765-4321" />
                  <Field label="E-mail" name="email" type="email" />
                  <Field label="CPF" name="cpf" inputMode="numeric" hint="Guardado cifrado." />
                  <Field label="Nascimento" name="birth_date" type="date" />
                  {canAssign ? (
                    <SelectField
                      label="Responsável"
                      name="owner_user_id"
                      defaultValue=""
                      placeholder="Sem responsável"
                      options={members.map((m) => ({ value: m.id, label: m.name }))}
                    />
                  ) : null}
                  <Field label="Etiquetas" name="tags" placeholder="vip, indicação" hint="Separe por vírgula." />
                </div>
                <CustomFieldInputs defs={defs} />
              </FormDialog>
            ) : null}
          </>
        }
      />

      <form className={FILTER_BAR_CLASS} role="search" aria-label="Buscar contatos">
        <div className="grid gap-1">
          <label htmlFor="q" className="text-muted-foreground text-xs">
            Buscar
          </label>
          <input id="q" name="q" defaultValue={filters.q} placeholder="Nome, telefone, e-mail ou CPF" className={`${SELECT_CLASS} w-72`} />
        </div>
        <div className="grid gap-1">
          <label htmlFor="tag" className="text-muted-foreground text-xs">
            Etiqueta
          </label>
          <select id="tag" name="tag" defaultValue={filters.tag ?? ""} className={`${SELECT_CLASS} w-36`}>
            <option value="">Todas</option>
            {tags.map((t) => (
              <option key={t.id} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <label htmlFor="owner" className="text-muted-foreground text-xs">
            Responsável
          </label>
          <select id="owner" name="owner" defaultValue={filters.owner ?? ""} className={`${SELECT_CLASS} w-44`}>
            <option value="">Todos</option>
            <option value="me">Meus</option>
            <option value="none">Sem responsável</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" size="sm" variant="outline">
          Buscar
        </Button>
        {filtered ? (
          <Button asChild size="sm" variant="ghost">
            <Link href="/crm/contatos">Limpar</Link>
          </Button>
        ) : null}
      </form>

      {result.items.length ? (
        <TableCard>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nome</TableHead>
              <TableHead>Telefone</TableHead>
              <TableHead className="hidden md:table-cell">E-mail</TableHead>
              <TableHead className="hidden lg:table-cell">Etiquetas</TableHead>
              <TableHead>Responsável</TableHead>
              <TableHead className="text-right">Leads abertos</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.items.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="flex items-center gap-2.5">
                  <Initials name={c.name} className="size-8" />
                  <Link href={`/crm/contatos/${c.id}`} className="hover:text-primary font-medium underline-offset-4 hover:underline">
                    {c.name}
                  </Link>
                  {c.blocked_at ? <span className="text-destructive ml-2 text-xs">bloqueado</span> : null}
                  {c.anonymized_at ? <span className="text-muted-foreground ml-2 text-xs">anonimizado</span> : null}
                  </span>
                </TableCell>
                <TableCell className="tabular-nums">{c.phone_e164 ? formatPhone(c.phone_e164) : "—"}</TableCell>
                <TableCell className="hidden md:table-cell">{c.email ?? "—"}</TableCell>
                <TableCell className="hidden lg:table-cell">
                  <TagList tags={c.tags} colors={tagColors} />
                </TableCell>
                <TableCell>{c.owner_name ?? <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="text-right tabular-nums">{c.open_leads ?? 0}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </TableCard>
      ) : (
        <EmptyState title={filtered ? "Nenhum contato encontrado" : "Nenhum contato ainda"}>
          {filtered ? "Tente outra busca." : "Cadastre o primeiro ou importe uma planilha."}
        </EmptyState>
      )}

      <div className="flex justify-end gap-2">
        {filters.cursor ? (
          <Button asChild variant="outline" size="sm">
            <Link href="/crm/contatos">Início</Link>
          </Button>
        ) : null}
        {nextHref ? (
          <Button asChild variant="outline" size="sm">
            <Link href={nextHref}>Próxima página</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
