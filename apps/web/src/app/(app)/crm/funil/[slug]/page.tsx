import Link from "next/link";
import { notFound } from "next/navigation";
import { PlusIcon, SettingsIcon } from "lucide-react";
import { can } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/app-shell/page-header";
import { Field, FormDialog, SELECT_CLASS, SelectField } from "@/components/form";
import { CompanyPicker, ContactPicker } from "@/components/crm/pickers";
import { requireOrg } from "@/server/session";
import { listMemberOptions, listTagCatalog, orgPrefs } from "@/server/services/crm-common";
import { getBoard, listPipelines } from "@/server/services/pipelines";
import { createLeadAction } from "../../actions";
import { Kanban } from "./kanban";

type Search = { q?: string; owner?: string; tag?: string; status?: string };

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return { title: `Funil · ${slug}` };
}

export default async function BoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Search>;
}) {
  const { ctx } = await requireOrg("leads.read");
  const { slug } = await params;
  const sp = await searchParams;
  const filters = {
    q: sp.q || undefined,
    owner: sp.owner || undefined,
    tag: sp.tag || undefined,
    status: ["open", "won", "lost"].includes(sp.status ?? "") ? sp.status : "all",
  };
  const [board, pipelines, members, tags, prefs] = await Promise.all([
    getBoard(ctx, slug, filters).catch(() => null),
    listPipelines(ctx),
    listMemberOptions(ctx),
    listTagCatalog(ctx),
    orgPrefs(ctx),
  ]);
  if (!board) notFound();

  const { pipeline, stages, leads, lossReasons } = board;
  const v = pipeline.vocabulary;
  const canWrite = can(ctx.role, "leads.write");
  const canAssign = can(ctx.role, "leads.assign");
  const openStages = stages.filter((s) => !s.is_won && !s.is_lost);
  const tagColors = Object.fromEntries(tags.map((t) => [t.name, t.color]));
  const filtered = Boolean(filters.q || filters.owner || filters.tag || filters.status !== "all");

  return (
    <div className="grid gap-4">
      <PageHeader
        title={pipeline.name}
        description={`${leads.length} ${leads.length === 1 ? v.lead_singular.toLowerCase() : v.lead_plural.toLowerCase()} no quadro${filtered ? " (filtrado)" : ""}.`}
        actions={
          <>
            {can(ctx.role, "pipelines.manage") ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/configuracoes/funis/${pipeline.id}`}>
                  <SettingsIcon /> Configurar
                </Link>
              </Button>
            ) : null}
            {canWrite ? (
              <FormDialog
                action={createLeadAction}
                title={`Novo ${v.lead_singular.toLowerCase()}`}
                trigger={
                  <>
                    <PlusIcon /> Novo {v.lead_singular.toLowerCase()}
                  </>
                }
                triggerSize="sm"
                submitLabel="Criar"
                wide
              >
                <input type="hidden" name="pipeline_id" value={pipeline.id} />
                <Field label="Título" name="title" required placeholder="Ex.: Implante dentário" />
                <ContactPicker />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Valor (R$)" name="value" inputMode="decimal" placeholder="0,00" />
                  <SelectField
                    label="Etapa"
                    name="stage_id"
                    defaultValue={openStages[0]?.id}
                    options={openStages.map((s) => ({ value: s.id, label: s.name }))}
                  />
                  {canAssign ? (
                    <SelectField
                      label="Responsável"
                      name="owner_user_id"
                      defaultValue={ctx.userId}
                      placeholder="Sem responsável"
                      options={members.map((m) => ({ value: m.id, label: m.name }))}
                    />
                  ) : null}
                  <Field label="Previsão de fechamento" name="expected_close_at" type="date" />
                </div>
                <CompanyPicker />
                <Field label="Etiquetas" name="tags" placeholder="vip, indicação" hint="Separe por vírgula." />
              </FormDialog>
            ) : null}
          </>
        }
      />

      {pipelines.length > 1 ? (
        <nav aria-label="Funis" className="flex flex-wrap gap-1">
          {pipelines.map((p) => (
            <Button key={p.id} asChild size="sm" variant={p.id === pipeline.id ? "secondary" : "ghost"}>
              <Link href={`/crm/funil/${p.slug}`} aria-current={p.id === pipeline.id ? "page" : undefined}>
                {p.name}
              </Link>
            </Button>
          ))}
        </nav>
      ) : null}

      <form className="flex flex-wrap items-end gap-2" role="search" aria-label="Filtrar o quadro">
        <div className="grid gap-1">
          <label htmlFor="q" className="text-muted-foreground text-xs">
            Buscar
          </label>
          <input id="q" name="q" defaultValue={filters.q} placeholder="Título ou contato" className={`${SELECT_CLASS} w-56`} />
        </div>
        <div className="grid gap-1">
          <label htmlFor="owner" className="text-muted-foreground text-xs">
            Responsável
          </label>
          <select id="owner" name="owner" defaultValue={filters.owner ?? ""} className={`${SELECT_CLASS} w-44`}>
            <option value="">Todos</option>
            <option value="me">Meus</option>
            <option value="none">Sem responsável</option>
            {canAssign || ctx.role === "viewer"
              ? members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))
              : null}
          </select>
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
          <label htmlFor="status" className="text-muted-foreground text-xs">
            Situação
          </label>
          <select id="status" name="status" defaultValue={filters.status} className={`${SELECT_CLASS} w-32`}>
            <option value="all">Todas</option>
            <option value="open">Em aberto</option>
            <option value="won">{v.won}</option>
            <option value="lost">{v.lost}</option>
          </select>
        </div>
        <Button type="submit" size="sm" variant="outline">
          Filtrar
        </Button>
        {filtered ? (
          <Button asChild size="sm" variant="ghost">
            <Link href={`/crm/funil/${pipeline.slug}`}>Limpar</Link>
          </Button>
        ) : null}
      </form>

      <Kanban
        stages={stages}
        leads={leads}
        lossReasons={lossReasons}
        vocabulary={v}
        canWrite={canWrite}
        currency={prefs.currency}
        timezone={prefs.timezone}
        tagColors={tagColors}
      />
    </div>
  );
}
