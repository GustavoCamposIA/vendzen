import Link from "next/link";
import { AUTOMATION_ACTIONS, AUTOMATION_RUN_STATUS_LABELS, AUTOMATION_STEP_STATUS_LABELS, AUTOMATION_TRIGGERS, type AutomationTrigger } from "@vendzen/core";
import { CaptureTable } from "@/components/automations/capture-table";
import { StatusDot } from "@/components/automations/shared";
import { ActionForm, SubmitButton } from "@/components/form";
import { RealtimeRefresh } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RequestCtx } from "@/server/context";
import { requireOrg } from "@/server/session";
import { getAutomationRun, listAutomationRules, listAutomationRuns } from "@/server/services/automations";
import { listCaptures, listWebhookSources } from "@/server/services/capture";
import { orgPrefs } from "@/server/services/crm-common";
import { cn } from "cn";
import { reprocessCaptureAction, retryRunAction } from "../actions";

export const metadata = { title: "Atividade das automações" };

type Search = { aba?: string; regra?: string; fonte?: string; status?: string; execucao?: string };

const RUN_TONE = { ok: "ok", executando: "muted", retida: "warn", pulada: "muted", erro: "error" } as const;
const STEP_TONE = { ok: "ok", pulada: "muted", aguardando: "warn", erro: "error" } as const;
const BASE = "/canais/automacoes/atividade";

function href(sp: Search, patch: Partial<Search>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...sp, ...patch })) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${BASE}?${s}` : BASE;
}

/** Resumo legível do resultado de um passo. */
function describe(action: string, result: unknown): string | null {
  const r = (result ?? {}) as Record<string, unknown>;
  if (r.resume_at) return `Continua em ${new Date(String(r.resume_at)).toLocaleString("pt-BR")}`;
  if (action === "webhook_call" && r.status) return `HTTP ${String(r.status)}`;
  if (r.stage) return `Etapa: ${String(r.stage)}`;
  if (r.tag) return `Tag: ${String(r.tag)}`;
  if (r.key) return `${String(r.key)} = ${String(r.value ?? "")}`;
  if (typeof r.created === "number") return `${r.created} tarefa(s)`;
  if (r.conversation_created) return "Conversa criada";
  return null;
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ctx } = await requireOrg("automations.manage");
  const sp = await searchParams;
  const tab = sp.aba === "recebidos" || (sp.fonte && sp.aba !== "execucoes") ? "recebidos" : "execucoes";
  const prefs = await orgPrefs(ctx);
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: prefs.timezone, dateStyle: "short", timeStyle: "medium" });

  return (
    <div className="grid gap-4">
      <RealtimeRefresh kinds={["automation", "capture"]} />
      <nav aria-label="Tipo de atividade" className="bg-muted flex w-fit gap-0.5 rounded-lg p-0.5">
        <Button asChild size="sm" variant={tab === "execucoes" ? "tabActive" : "tab"}>
          <Link href={href({}, { aba: "execucoes" })} aria-current={tab === "execucoes" ? "page" : undefined}>
            Execuções
          </Link>
        </Button>
        <Button asChild size="sm" variant={tab === "recebidos" ? "tabActive" : "tab"}>
          <Link href={href({}, { aba: "recebidos" })} aria-current={tab === "recebidos" ? "page" : undefined}>
            Recebidos
          </Link>
        </Button>
      </nav>
      {tab === "execucoes" ? <Runs ctx={ctx} sp={sp} fmt={fmt} /> : <Captures ctx={ctx} sp={sp} timezone={prefs.timezone} />}
    </div>
  );
}

async function Runs({ ctx, sp, fmt }: { ctx: RequestCtx; sp: Search; fmt: Intl.DateTimeFormat }) {
    const [rules, runs, detail] = await Promise.all([
      listAutomationRules(ctx),
      listAutomationRuns(ctx, { rule_id: sp.regra, status: sp.status, limit: 100 }),
      sp.execucao ? getAutomationRun(ctx, sp.execucao) : Promise.resolve(null),
    ]);
    return (
      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Execuções</CardTitle>
            <CardDescription>Cada vez que uma automação rodou para um contato. Guardadas por 180 dias.</CardDescription>
            <form action={BASE} className="flex flex-wrap gap-2 pt-2">
              <input type="hidden" name="aba" value="execucoes" />
              <label className="sr-only" htmlFor="f-regra">
                Automação
              </label>
              <select id="f-regra" name="regra" defaultValue={sp.regra ?? ""} className="border-input bg-card shadow-field h-8 rounded-md border px-2 text-sm">
                <option value="">Todas as automações</option>
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="f-status">
                Situação
              </label>
              <select id="f-status" name="status" defaultValue={sp.status ?? ""} className="border-input bg-card shadow-field h-8 rounded-md border px-2 text-sm">
                <option value="">Qualquer situação</option>
                {Object.entries(AUTOMATION_RUN_STATUS_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <Button type="submit" size="sm" variant="outline">
                Filtrar
              </Button>
            </form>
          </CardHeader>
          <CardContent>
            {runs.length === 0 ? (
              <p className="text-muted-foreground text-sm">Nenhuma execução com esses filtros.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Quando</TableHead>
                    <TableHead>Automação</TableHead>
                    <TableHead>Para</TableHead>
                    <TableHead>Situação</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((x) => (
                    <TableRow key={x.id} className={cn("align-top", sp.execucao === x.id && "bg-muted/60")}>
                      <TableCell className="text-sm whitespace-nowrap">
                        <Link href={href(sp, { execucao: x.id })} className="underline-offset-4 hover:underline">
                          {fmt.format(new Date(x.started_at))}
                        </Link>
                        {x.test ? <span className="text-muted-foreground block text-xs">teste</span> : null}
                      </TableCell>
                      <TableCell className="max-w-48 text-sm">
                        <span className="block truncate">{x.rule_name}</span>
                        <span className="text-muted-foreground block truncate text-xs">{AUTOMATION_TRIGGERS[x.trigger as AutomationTrigger] ?? x.trigger}</span>
                      </TableCell>
                      <TableCell className="max-w-48 text-sm">
                        <span className="block truncate">{x.contact_name ?? (x.contact_id ? "Contato" : "—")}</span>
                        {x.lead_title ? <span className="text-muted-foreground block truncate text-xs">{x.lead_title}</span> : null}
                      </TableCell>
                      <TableCell className="max-w-56 text-sm">
                        <span className="inline-flex items-center gap-1.5">
                          <StatusDot tone={RUN_TONE[x.status]} /> {AUTOMATION_RUN_STATUS_LABELS[x.status]}
                        </span>
                        {x.reason ? <span className={cn("block truncate text-xs", x.status === "erro" ? "text-destructive" : "text-muted-foreground")}>{x.reason}</span> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="text-base">Passo a passo</CardTitle>
            {detail ? (
              <CardDescription>
                <Link href={`/canais/automacoes/${detail.rule_id}`} className="underline-offset-4 hover:underline">
                  {detail.rule_name}
                </Link>
                {detail.contact_id ? (
                  <>
                    {" para "}
                    <Link href={`/crm/contatos/${detail.contact_id}`} className="underline-offset-4 hover:underline">
                      {detail.contact_name ?? "contato"}
                    </Link>
                  </>
                ) : null}
                {detail.depth > 1 ? ` · em cadeia (nível ${detail.depth})` : ""}
              </CardDescription>
            ) : (
              <CardDescription>Escolha uma execução para ver o que cada ação fez.</CardDescription>
            )}
          </CardHeader>
          {detail ? (
            <CardContent className="grid gap-3">
              <ol className="grid gap-2">
                {((detail.rule_actions ?? []) as { type: keyof typeof AUTOMATION_ACTIONS }[]).map((a, i) => {
                  const step = detail.steps.find((s) => s.position === i);
                  const info = step ? (step.error ?? describe(step.action, step.result)) : null;
                  return (
                    <li key={i} className="grid gap-0.5 rounded-md border p-2 text-sm">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {i + 1}. {AUTOMATION_ACTIONS[a.type] ?? a.type}
                        </span>
                        <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                          {step ? (
                            <>
                              <StatusDot tone={STEP_TONE[step.status]} /> {AUTOMATION_STEP_STATUS_LABELS[step.status]}
                              {step.attempts > 1 ? ` (${step.attempts}ª tentativa)` : ""}
                            </>
                          ) : (
                            "Não chegou aqui"
                          )}
                        </span>
                      </span>
                      {info ? <span className={cn("text-xs", step?.status === "erro" ? "text-destructive" : "text-muted-foreground")}>{info}</span> : null}
                    </li>
                  );
                })}
              </ol>
              {detail.status === "retida" && detail.resume_at ? (
                <p className="text-muted-foreground text-xs">Continua em {fmt.format(new Date(detail.resume_at))}.</p>
              ) : null}
              {detail.status === "erro" ? (
                <ActionForm action={retryRunAction} toastErrors>
                  <input type="hidden" name="id" value={detail.id} />
                  <SubmitButton size="sm" variant="outline">
                    Tentar de novo a partir do passo com erro
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </CardContent>
          ) : null}
        </Card>
      </div>
    );
  }

async function Captures({ ctx, sp, timezone }: { ctx: RequestCtx; sp: Search; timezone: string }) {
    const [sources, rows] = await Promise.all([listWebhookSources(ctx), listCaptures(ctx, { source_id: sp.fonte, status: sp.status, limit: 100 })]);
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recebidos</CardTitle>
          <CardDescription>Tudo que chegou pelas URLs de captação, com o que virou contato e lead. Guardados por 90 dias.</CardDescription>
          <form action={BASE} className="flex flex-wrap gap-2 pt-2">
            <input type="hidden" name="aba" value="recebidos" />
            <label className="sr-only" htmlFor="f-fonte">
              Fonte
            </label>
            <select id="f-fonte" name="fonte" defaultValue={sp.fonte ?? ""} className="border-input bg-card shadow-field h-8 rounded-md border px-2 text-sm">
              <option value="">Todas as fontes</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <label className="sr-only" htmlFor="f-cstatus">
              Situação
            </label>
            <select id="f-cstatus" name="status" defaultValue={sp.status ?? ""} className="border-input bg-card shadow-field h-8 rounded-md border px-2 text-sm">
              <option value="">Qualquer situação</option>
              <option value="processado">Processado</option>
              <option value="ignorado">Ignorado</option>
              <option value="erro">Erro</option>
              <option value="recebido">Na fila</option>
            </select>
            <Button type="submit" size="sm" variant="outline">
              Filtrar
            </Button>
          </form>
        </CardHeader>
        <CardContent>
          <CaptureTable rows={rows} timezone={timezone} reprocess={reprocessCaptureAction} />
        </CardContent>
      </Card>
    );
  }
