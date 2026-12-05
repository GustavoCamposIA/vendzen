"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import {
  AUTOMATION_ACTIONS,
  AUTOMATION_TRIGGERS,
  NOTIFY_TEAM_TARGETS,
  CONDITION_FIELDS,
  CONDITION_OPS,
  DATE_FIELDS,
  TEMPLATE_VARIABLES,
  TIME_TRIGGERS,
  WEEKDAYS,
  type AutomationActionType,
  type AutomationTrigger,
  type ConditionOp,
} from "@vendzen/core";
import { ContactSearch } from "@/components/crm/pickers";
import { FormError, SELECT_CLASS, SubmitButton } from "@/components/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { RevealOnce } from "./shared";

type Stage = { id: string; name: string; is_won: boolean; is_lost: boolean };
export type RuleEditorOptions = {
  pipelines: { id: string; name: string; stages: Stage[] }[];
  lossReasons: { id: string; name: string; pipeline_id: string | null }[];
  members: { id: string; name: string }[];
  sectors: { id: string; name: string }[];
  channels: { id: string; name: string }[];
  sources: { id: string; name: string }[];
  customFields: { entity: "contact" | "lead"; key: string; label: string; type: string }[];
  eventTypes: { id: string; name: string }[];
  followupFlows: { id: string; name: string; entry_kind: string }[];
};

type Params = Record<string, unknown>;
type Cond = { field: string; op: ConditionOp; value?: string | number | string[] };
type Action = { type: AutomationActionType } & Record<string, unknown>;

export type RuleDraft = {
  name: string;
  description: string;
  trigger: AutomationTrigger;
  trigger_params: Params;
  conditions: { mode: "all" | "any"; items: Cond[] };
  actions: Action[];
  max_per_contact: number;
  window_hours: number;
  channel_session_id: string | null;
};

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

const FIELD_TYPES = CONDITION_FIELDS as Record<string, { label: string; type: string }>;

function opsFor(type: string): ConditionOp[] {
  switch (type) {
    case "list":
      return ["contains", "not_contains", "is_set", "is_empty"];
    case "text":
      return ["eq", "neq", "contains", "not_contains", "is_set", "is_empty"];
    case "number":
    case "money":
      return ["eq", "neq", "gt", "gte", "lt", "lte"];
    case "weekday":
      return ["eq", "neq"];
    default:
      return ["eq", "neq", "is_set", "is_empty"];
  }
}

const needsValue = (op: ConditionOp) => op !== "is_set" && op !== "is_empty";

export function Select({
  label,
  value,
  onChange,
  options,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={`grid gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      <select id={id} className={SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function TextInput({
  label,
  value,
  onChange,
  hint,
  type = "text",
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "onChange" | "value"> & { label: string; value: string | number | undefined; onChange: (v: string) => void; hint?: string }) {
  const id = useId();
  return (
    <div className={`grid gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={type} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...props} />
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4" /> {label}
    </label>
  );
}

/** Texto com variáveis: os botões inserem {{variável}} no fim. */
export function TemplateText({ label, value, onChange, rows = 4, maxLength }: { label: string; value: string; onChange: (v: string) => void; rows?: number; maxLength: number }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {rows > 1 ? (
        <Textarea id={id} value={value} rows={rows} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input id={id} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
      )}
      <div className="flex flex-wrap gap-1" aria-label="Inserir variável">
        {Object.entries(TEMPLATE_VARIABLES).map(([k, l]) => (
          <button
            key={k}
            type="button"
            title={l}
            className="bg-muted hover:bg-accent rounded px-1.5 py-0.5 font-mono text-[11px]"
            onClick={() => onChange(`${value}${value && !value.endsWith(" ") ? " " : ""}{{${k}}}`)}
          >
            {`{{${k}}}`}
          </button>
        ))}
      </div>
    </div>
  );
}

const DEFAULT_ACTION: Record<AutomationActionType, Action> = {
  tag_add: { type: "tag_add", target: "contact", tag: "" },
  tag_remove: { type: "tag_remove", target: "contact", tag: "" },
  lead_create: { type: "lead_create", pipeline_id: "", stage_id: "" },
  lead_move: { type: "lead_move", stage_id: "" },
  lead_win: { type: "lead_win" },
  lead_lose: { type: "lead_lose", lost_reason_id: "" },
  lead_assign: { type: "lead_assign", mode: "fixo", user_id: "" },
  conversation_assign: { type: "conversation_assign", user_id: "", sector_id: "" },
  task_create: { type: "task_create", title: "", due_in_hours: 24, assignee: "lead_owner" },
  task_plan: { type: "task_plan" },
  field_set: { type: "field_set", target: "lead", key: "expected_close_at", value: "" },
  whatsapp_send: { type: "whatsapp_send", text: "" },
  webhook_call: { type: "webhook_call", url: "https://" },
  notify_team: { type: "notify_team", target: "dono_lead", title: "" },
  wait: { type: "wait", minutes: 60 },
  followup_start: { type: "followup_start", flow_id: "" },
  followup_stop: { type: "followup_stop" },
};

/** Tira campos vazios opcionais antes de mandar (o esquema recusa "" em uuid). */
function clean(rule: RuleDraft): RuleDraft {
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== undefined && v !== null));
  return {
    ...rule,
    trigger_params: strip(rule.trigger_params),
    conditions: { mode: rule.conditions.mode, items: rule.conditions.items.map((c) => (needsValue(c.op) ? c : { field: c.field, op: c.op })) },
    actions: rule.actions.map((a) => {
      const out = strip(a) as Action;
      if (a.type === "lead_assign") return a.mode === "fixo" ? { type: a.type, mode: "fixo", user_id: a.user_id } : { type: a.type, mode: "rodizio", pool: a.pool };
      return out;
    }),
    channel_session_id: rule.channel_session_id || null,
  };
}

export function RuleEditor({
  ruleId,
  initial,
  options,
  saveAction,
  dryRun,
}: {
  ruleId?: string;
  initial: RuleDraft;
  options: RuleEditorOptions;
  saveAction: FormAction;
  dryRun: FormAction;
}) {
  const router = useRouter();
  const [rule, setRule] = useState<RuleDraft>(initial);
  const [state, formAction] = useActionState(saveAction, initialActionState);
  const secret = state.ok ? ((state.data?.webhook_secret as string | null | undefined) ?? null) : null;

  useEffect(() => {
    if (!state.ok) return;
    if (state.message) toast.success(state.message);
    const s = state.data?.webhook_secret as string | null | undefined;
    const id = state.data?.id as string | undefined;
    if (!ruleId && id && !s) router.push(`/canais/automacoes/${id}`);
  }, [state, ruleId, router]);

  const set = <K extends keyof RuleDraft>(k: K, v: RuleDraft[K]) => setRule((r) => ({ ...r, [k]: v }));
  const setParam = (k: string, v: unknown) => setRule((r) => ({ ...r, trigger_params: { ...r.trigger_params, [k]: v } }));
  const setAction = (i: number, patch: Record<string, unknown>) => setRule((r) => ({ ...r, actions: r.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));
  const setCond = (i: number, patch: Partial<Cond>) =>
    setRule((r) => ({ ...r, conditions: { ...r.conditions, items: r.conditions.items.map((c, j) => (j === i ? { ...c, ...patch } : c)) } }));

  const allStages = options.pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, pipeline: p.name, pipeline_id: p.id })));
  const stageOptions = (pipelineId?: unknown, opts: { noLost?: boolean } = {}) =>
    allStages
      .filter((s) => (!pipelineId || s.pipeline_id === pipelineId) && (!opts.noLost || !s.is_lost))
      .map((s) => ({ value: s.id, label: pipelineId ? s.name : `${s.pipeline} → ${s.name}` }));
  const pipelineOptions = options.pipelines.map((p) => ({ value: p.id, label: p.name }));
  const memberOptions = options.members.map((m) => ({ value: m.id, label: m.name }));
  const sends = rule.actions.some((a) => a.type === "whatsapp_send");
  const p = rule.trigger_params;
  const str = (v: unknown) => (v == null ? "" : String(v));

  const fieldOptions = [
    ...Object.entries(FIELD_TYPES).map(([value, f]) => ({ value, label: f.label })),
    ...options.customFields.map((f) => ({ value: `${f.entity}.custom.${f.key}`, label: `${f.entity === "contact" ? "Contato" : "Lead"}: ${f.label}` })),
  ];
  const fieldType = (field: string) =>
    FIELD_TYPES[field]?.type ?? (options.customFields.find((f) => `${f.entity}.custom.${f.key}` === field)?.type === "number" ? "number" : "text");

  const draftJson = JSON.stringify(clean(rule));

  return (
    <div className="grid gap-6">
      <form action={formAction} className="grid gap-6" noValidate>
        {ruleId ? <input type="hidden" name="id" value={ruleId} /> : null}
        <input type="hidden" name="rule" value={draftJson} />
        <FormError state={state} />
        {!state.ok && state.fieldErrors && Object.keys(state.fieldErrors).length > 1 ? (
          <ul className="text-destructive grid list-disc gap-0.5 pl-5 text-sm">
            {Object.entries(state.fieldErrors).map(([path, msg]) => (
              <li key={path}>
                {pathLabel(path)}: {msg}
              </li>
            ))}
          </ul>
        ) : null}

        <Card>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <TextInput label="Nome" value={rule.name} onChange={(v) => set("name", v)} maxLength={80} required />
            <TextInput label="Descrição (opcional)" value={rule.description} onChange={(v) => set("description", v)} maxLength={500} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>QUANDO</CardTitle>
            <CardDescription>O que dispara a automação.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Gatilho"
              value={rule.trigger}
              onChange={(v) => setRule((r) => ({ ...r, trigger: v as AutomationTrigger, trigger_params: v === "lead.idle" ? { hours: 72 } : v === "conversation.no_reply" ? { hours: 1 } : v === "date.reached" ? { field: "contact.birth_date", offset_days: 0, hour: 9 } : {} }))}
              options={Object.entries(AUTOMATION_TRIGGERS).map(([value, label]) => ({ value, label }))}
              className="sm:col-span-2"
            />
            {rule.trigger === "capture.received" ? (
              <>
                <Select label="Fonte" value={str(p.source_id)} onChange={(v) => setParam("source_id", v)} options={options.sources.map((s) => ({ value: s.id, label: s.name }))} placeholder="Qualquer fonte" />
                <div className="grid content-end gap-2">
                  <Check label="Só contato novo" checked={!!p.only_new_contact} onChange={(v) => setParam("only_new_contact", v)} />
                  <Check label="Ignorar lead de teste" checked={!!p.skip_test} onChange={(v) => setParam("skip_test", v)} />
                </div>
              </>
            ) : null}
            {rule.trigger.startsWith("booking.") ? (
              <Select
                label="Tipo de reunião"
                value={str(p.event_type_id)}
                onChange={(v) => setParam("event_type_id", v)}
                options={options.eventTypes.map((t) => ({ value: t.id, label: t.name }))}
                placeholder="Qualquer tipo"
              />
            ) : null}
            {["lead.created", "lead.stage_changed", "lead.won", "lead.lost", "lead.idle"].includes(rule.trigger) ? (
              <Select label="Funil" value={str(p.pipeline_id)} onChange={(v) => setParam("pipeline_id", v)} options={pipelineOptions} placeholder="Qualquer funil" />
            ) : null}
            {rule.trigger === "lead.created" || rule.trigger === "lead.idle" ? (
              <Select label="Etapa" value={str(p.stage_id)} onChange={(v) => setParam("stage_id", v)} options={stageOptions(p.pipeline_id)} placeholder="Qualquer etapa" />
            ) : null}
            {rule.trigger === "lead.stage_changed" ? (
              <>
                <Select label="Para a etapa" value={str(p.to_stage_id)} onChange={(v) => setParam("to_stage_id", v)} options={stageOptions(p.pipeline_id)} placeholder="Qualquer etapa" />
                <Select label="Vindo da etapa" value={str(p.from_stage_id)} onChange={(v) => setParam("from_stage_id", v)} options={stageOptions(p.pipeline_id)} placeholder="Qualquer etapa" />
              </>
            ) : null}
            {rule.trigger.includes("tag_") ? <TextInput label="Tag" value={str(p.tag)} onChange={(v) => setParam("tag", v)} hint="Vazio = qualquer tag." maxLength={40} /> : null}
            {rule.trigger.startsWith("followup.") ? (
              <Select
                label="Fluxo de follow-up"
                value={str(p.flow_id)}
                onChange={(v) => setParam("flow_id", v)}
                options={options.followupFlows.map((f) => ({ value: f.id, label: f.name }))}
                placeholder="Qualquer fluxo"
              />
            ) : null}
            {rule.trigger === "message.received" || rule.trigger === "conversation.resolved" ? (
              <Select label="Número" value={str(p.channel_session_id)} onChange={(v) => setParam("channel_session_id", v)} options={options.channels.map((c) => ({ value: c.id, label: c.name }))} placeholder="Qualquer número" />
            ) : null}
            {rule.trigger === "lead.idle" || rule.trigger === "conversation.no_reply" ? (
              <TextInput
                label={rule.trigger === "lead.idle" ? "Horas parado na etapa" : "Horas sem resposta da equipe"}
                type="number"
                min={0.05}
                step="any"
                value={str(p.hours)}
                onChange={(v) => setParam("hours", v === "" ? "" : Number(v))}
                hint="Conferido a cada 5 minutos; dispara uma vez por parada."
              />
            ) : null}
            {rule.trigger === "date.reached" ? (
              <>
                <Select
                  label="Data"
                  value={str(p.field)}
                  onChange={(v) => setParam("field", v)}
                  options={[
                    ...Object.entries(DATE_FIELDS).map(([value, label]) => ({ value, label })),
                    ...options.customFields.filter((f) => f.type === "date").map((f) => ({ value: `${f.entity}.custom.${f.key}`, label: `${f.entity === "contact" ? "Contato" : "Lead"}: ${f.label}` })),
                  ]}
                />
                <div className="grid grid-cols-2 gap-3">
                  <TextInput label="Dias antes (−) / depois (+)" type="number" min={-365} max={365} value={str(p.offset_days)} onChange={(v) => setParam("offset_days", Number(v))} />
                  <TextInput label="Hora" type="number" min={0} max={23} value={str(p.hour)} onChange={(v) => setParam("hour", Number(v))} />
                </div>
              </>
            ) : null}
            {TIME_TRIGGERS.includes(rule.trigger) ? <p className="text-muted-foreground text-xs sm:col-span-2">Gatilho de tempo: a varredura roda a cada 5 minutos no fuso da organização.</p> : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>SE</CardTitle>
            <CardDescription>Condições (opcional). Sem condições, toda vez que o gatilho acontecer.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {rule.conditions.items.length > 1 ? (
              <Select
                label="Precisa bater"
                value={rule.conditions.mode}
                onChange={(v) => set("conditions", { ...rule.conditions, mode: v as "all" | "any" })}
                options={[
                  { value: "all", label: "Todas as condições" },
                  { value: "any", label: "Alguma das condições" },
                ]}
                className="max-w-xs"
              />
            ) : null}
            {rule.conditions.items.map((c, i) => {
              const type = fieldType(c.field);
              const ops = opsFor(type);
              return (
                <div key={i} className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_12rem_1fr_auto]">
                  <Select label="Campo" value={c.field} onChange={(v) => setCond(i, { field: v, op: opsFor(fieldType(v))[0]!, value: undefined })} options={fieldOptions} />
                  <Select label="Operador" value={c.op} onChange={(v) => setCond(i, { op: v as ConditionOp })} options={ops.map((o) => ({ value: o, label: CONDITION_OPS[o] }))} />
                  {needsValue(c.op) ? (
                    <ConditionValue type={type} value={c.value} onChange={(v) => setCond(i, { value: v })} options={options} allStages={allStages} />
                  ) : (
                    <span />
                  )}
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remover condição ${i + 1}`} onClick={() => set("conditions", { ...rule.conditions, items: rule.conditions.items.filter((_, j) => j !== i) })}>
                    <Trash2Icon />
                  </Button>
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() => set("conditions", { ...rule.conditions, items: [...rule.conditions.items, { field: "contact.tags", op: "contains", value: "" }] })}
            >
              <PlusIcon /> Adicionar condição
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>ENTÃO</CardTitle>
            <CardDescription>As ações, na ordem. Se uma falhar, as seguintes não rodam (dá para tentar de novo em Atividade).</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {rule.actions.map((a, i) => (
              <div key={i} className="grid gap-3 rounded-lg border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {i + 1}. {AUTOMATION_ACTIONS[a.type]}
                  </span>
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" size="icon" aria-label="Subir" disabled={i === 0} onClick={() => set("actions", swap(rule.actions, i, i - 1))}>
                      <ArrowUpIcon />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" aria-label="Descer" disabled={i === rule.actions.length - 1} onClick={() => set("actions", swap(rule.actions, i, i + 1))}>
                      <ArrowDownIcon />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remover ação ${i + 1}`} onClick={() => set("actions", rule.actions.filter((_, j) => j !== i))}>
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
                <ActionFields action={a} onChange={(patch) => setAction(i, patch)} options={options} stageOptions={stageOptions} pipelineOptions={pipelineOptions} memberOptions={memberOptions} />
              </div>
            ))}
            <AddAction onAdd={(t) => set("actions", [...rule.actions, { ...DEFAULT_ACTION[t] }])} />
          </CardContent>
        </Card>

        {sends ? (
          <Alert>
            <ShieldAlertIcon />
            <AlertTitle>Esta automação manda mensagem no WhatsApp</AlertTitle>
            <AlertDescription className="grid gap-1">
              <p>
                <strong>Risco de banimento:</strong> mensagens automáticas para quem nunca falou com o número são o principal motivo de bloqueio. Os limites do número
                (por hora, por dia, janela e aquecimento) continuam valendo, e quem pediu para sair (STOP) nunca recebe.
              </p>
              <p>
                <strong>LGPD:</strong> só mande para quem tem base legal — consentimento (por exemplo, a caixa marcada no formulário) ou legítimo interesse
                documentado. Use o limite por contato para não insistir.
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Limites</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <TextInput label="Vezes por contato" type="number" min={1} max={1000} value={rule.max_per_contact} onChange={(v) => set("max_per_contact", Number(v))} />
            <TextInput label="…a cada (horas)" type="number" min={1} max={8760} value={rule.window_hours} onChange={(v) => set("window_hours", Number(v))} />
            {sends ? (
              <Select
                label="Enviar pelo número"
                value={rule.channel_session_id ?? ""}
                onChange={(v) => set("channel_session_id", v || null)}
                options={options.channels.map((c) => ({ value: c.id, label: c.name }))}
                placeholder="O da última conversa (ou o primeiro conectado)"
              />
            ) : null}
          </CardContent>
        </Card>

        {secret ? (
          <RevealOnce
            title="Segredo de assinatura do webhook"
            description="Copie agora: ele não aparece de novo. O destino confere o cabeçalho X-Vendzen-Signature (t=…,v1=HMAC-SHA256 de “t.corpo”)."
            items={[{ label: "Segredo", value: secret }]}
          />
        ) : null}

        <div className="flex gap-2">
          <SubmitButton>{ruleId ? "Salvar" : "Criar (pausada)"}</SubmitButton>
          {secret && !ruleId && state.data?.id ? (
            <Button type="button" variant="outline" onClick={() => router.push(`/canais/automacoes/${String(state.data!.id)}`)}>
              Continuar
            </Button>
          ) : null}
        </div>
      </form>

      <DryRunPanel action={dryRun} draftJson={draftJson} />
    </div>
  );
}

/** "actions.1.tag" → "Ação 2"; "conditions.items.0.value" → "Condição 1". */
function pathLabel(path: string): string {
  const [head, a, b] = path.split(".");
  if (head === "actions" && a !== undefined) return `Ação ${Number(a) + 1}`;
  if (head === "conditions" && a === "items" && b !== undefined) return `Condição ${Number(b) + 1}`;
  return { name: "Nome", trigger_params: "Gatilho", max_per_contact: "Limite", window_hours: "Limite", channel_session_id: "Número" }[head ?? ""] ?? head ?? "Regra";
}

function swap<T>(list: T[], a: number, b: number): T[] {
  const out = [...list];
  [out[a], out[b]] = [out[b]!, out[a]!];
  return out;
}

function AddAction({ onAdd }: { onAdd: (t: AutomationActionType) => void }) {
  const [t, setT] = useState<AutomationActionType>("tag_add");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select label="Nova ação" value={t} onChange={(v) => setT(v as AutomationActionType)} options={Object.entries(AUTOMATION_ACTIONS).map(([value, label]) => ({ value, label }))} className="min-w-56" />
      <Button type="button" variant="outline" size="sm" onClick={() => onAdd(t)}>
        <PlusIcon /> Adicionar ação
      </Button>
    </div>
  );
}

function ConditionValue({
  type,
  value,
  onChange,
  options,
  allStages,
}: {
  type: string;
  value: Cond["value"];
  onChange: (v: Cond["value"]) => void;
  options: RuleEditorOptions;
  allStages: (Stage & { pipeline: string })[];
}) {
  const single = Array.isArray(value) ? (value[0] ?? "") : value == null ? "" : String(value);
  const choose = (opts: { value: string; label: string }[]) => <Select label="Valor" value={single} onChange={(v) => onChange(v)} options={opts} placeholder="Escolha…" />;
  switch (type) {
    case "stage":
      return choose(allStages.map((s) => ({ value: s.id, label: `${s.pipeline} → ${s.name}` })));
    case "pipeline":
      return choose(options.pipelines.map((p) => ({ value: p.id, label: p.name })));
    case "user":
      return choose(options.members.map((m) => ({ value: m.id, label: m.name })));
    case "channel":
      return choose(options.channels.map((c) => ({ value: c.id, label: c.name })));
    case "sector":
      return choose(options.sectors.map((s) => ({ value: s.id, label: s.name })));
    case "capture_source":
      return choose(options.sources.map((s) => ({ value: s.id, label: s.name })));
    case "weekday": {
      const days = Array.isArray(value) ? value : single ? [single] : [];
      return (
        <fieldset className="grid gap-1.5">
          <legend className="text-sm font-medium">Dias</legend>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={days.includes(String(i))}
                  onChange={(e) => onChange(e.target.checked ? [...days, String(i)] : days.filter((x) => x !== String(i)))}
                />
                {d.slice(0, 3)}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "number":
    case "money":
      return <TextInput label={type === "money" ? "Valor (R$)" : "Valor"} type="number" step="any" value={single} onChange={(v) => onChange(v === "" ? "" : Number(v))} />;
    default:
      return <TextInput label="Valor" value={single} onChange={(v) => onChange(v)} hint={type === "list" ? "Sem diferença de maiúsculas e acentos." : undefined} maxLength={500} />;
  }
}

function ActionFields({
  action: a,
  onChange,
  options,
  stageOptions,
  pipelineOptions,
  memberOptions,
}: {
  action: Action;
  onChange: (patch: Record<string, unknown>) => void;
  options: RuleEditorOptions;
  stageOptions: (pipelineId?: unknown, opts?: { noLost?: boolean }) => { value: string; label: string }[];
  pipelineOptions: { value: string; label: string }[];
  memberOptions: { value: string; label: string }[];
}) {
  const s = (v: unknown) => (v == null ? "" : String(v));
  const target = (
    <Select
      label="Em"
      value={s(a.target)}
      onChange={(v) => onChange({ target: v })}
      options={[
        { value: "contact", label: "Contato" },
        { value: "lead", label: "Lead (o aberto mais recente)" },
      ]}
    />
  );
  switch (a.type) {
    case "tag_add":
    case "tag_remove":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {target}
          <TextInput label="Tag" value={s(a.tag)} onChange={(v) => onChange({ tag: v })} maxLength={40} />
        </div>
      );
    case "lead_create":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Funil" value={s(a.pipeline_id)} onChange={(v) => onChange({ pipeline_id: v, stage_id: "" })} options={pipelineOptions} placeholder="Escolha…" />
          <Select label="Etapa" value={s(a.stage_id)} onChange={(v) => onChange({ stage_id: v })} options={a.pipeline_id ? stageOptions(a.pipeline_id, { noLost: true }) : []} placeholder="Escolha…" />
          <div className="sm:col-span-2">
            <TemplateText label="Título (opcional; padrão: nome do contato)" value={s(a.title)} onChange={(v) => onChange({ title: v })} rows={1} maxLength={160} />
          </div>
        </div>
      );
    case "lead_move":
      return <Select label="Para a etapa" value={s(a.stage_id)} onChange={(v) => onChange({ stage_id: v })} options={stageOptions(undefined, { noLost: true })} placeholder="Escolha…" />;
    case "lead_win":
      return <p className="text-muted-foreground text-sm">Move o lead para a etapa de ganho do funil dele.</p>;
    case "lead_lose":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Motivo da perda" value={s(a.lost_reason_id)} onChange={(v) => onChange({ lost_reason_id: v })} options={options.lossReasons.map((r) => ({ value: r.id, label: r.name }))} placeholder="Escolha…" />
          <TextInput label="Nota (opcional)" value={s(a.note)} onChange={(v) => onChange({ note: v })} maxLength={500} />
        </div>
      );
    case "lead_assign": {
      const pool = Array.isArray(a.pool) ? (a.pool as string[]) : [];
      return (
        <div className="grid gap-3">
          <Select
            label="Como"
            value={s(a.mode)}
            onChange={(v) => onChange({ mode: v })}
            options={[
              { value: "fixo", label: "Sempre a mesma pessoa" },
              { value: "rodizio", label: "Rodízio (quem tem menos leads abertos)" },
            ]}
          />
          {a.mode === "fixo" ? (
            <Select label="Responsável" value={s(a.user_id)} onChange={(v) => onChange({ user_id: v })} options={memberOptions} placeholder="Escolha…" />
          ) : (
            <fieldset className="grid gap-1.5">
              <legend className="text-sm font-medium">Quem entra no rodízio</legend>
              <div className="flex flex-wrap gap-3">
                {options.members.map((m) => (
                  <label key={m.id} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={pool.includes(m.id)} onChange={(e) => onChange({ pool: e.target.checked ? [...pool, m.id] : pool.filter((x) => x !== m.id) })} />
                    {m.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </div>
      );
    }
    case "conversation_assign":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Pessoa" value={s(a.user_id)} onChange={(v) => onChange({ user_id: v })} options={memberOptions} placeholder="Ninguém (fila do setor)" />
          <Select label="Setor" value={s(a.sector_id)} onChange={(v) => onChange({ sector_id: v })} options={options.sectors.map((x) => ({ value: x.id, label: x.name }))} placeholder="Manter o setor" />
        </div>
      );
    case "task_create":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TemplateText label="Título" value={s(a.title)} onChange={(v) => onChange({ title: v })} rows={1} maxLength={160} />
          </div>
          <TextInput label="Prazo (horas a partir de agora)" type="number" min={0} max={8760} value={s(a.due_in_hours)} onChange={(v) => onChange({ due_in_hours: Number(v) })} />
          <Select
            label="Responsável"
            value={s(a.assignee)}
            onChange={(v) => onChange({ assignee: v })}
            options={[
              { value: "lead_owner", label: "Dono do lead (ou do contato)" },
              { value: "contact_owner", label: "Dono do contato" },
              { value: "none", label: "Ninguém" },
              ...memberOptions,
            ]}
          />
          <div className="sm:col-span-2">
            <TextInput label="Descrição (opcional)" value={s(a.description)} onChange={(v) => onChange({ description: v })} maxLength={2000} />
          </div>
        </div>
      );
    case "task_plan":
      return <p className="text-muted-foreground text-sm">Cria as tarefas do plano da etapa atual do lead (as que ainda não estão abertas).</p>;
    case "field_set":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          {target}
          <Select
            label="Campo"
            value={s(a.key)}
            onChange={(v) => onChange({ key: v })}
            options={[
              ...(a.target === "lead" ? [{ value: "expected_close_at", label: "Previsão de fechamento" }] : []),
              ...options.customFields.filter((f) => f.entity === a.target).map((f) => ({ value: `custom.${f.key}`, label: f.label })),
            ]}
            placeholder="Escolha…"
          />
          <TextInput label="Valor" value={s(a.value)} onChange={(v) => onChange({ value: v })} hint={a.key === "expected_close_at" ? "AAAA-MM-DD ou +N (dias)." : "Aceita {{variáveis}}."} maxLength={500} />
        </div>
      );
    case "whatsapp_send":
      return <TemplateText label="Mensagem" value={s(a.text)} onChange={(v) => onChange({ text: v })} maxLength={4000} />;
    case "webhook_call":
      return (
        <TextInput
          label="URL (https)"
          type="url"
          value={s(a.url)}
          onChange={(v) => onChange({ url: v })}
          hint="POST com JSON do contato, lead e evento, assinado (X-Vendzen-Signature). Erro 5xx tenta de novo até 3 vezes."
          maxLength={500}
        />
      );
    case "notify_team":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label="Para quem"
            value={s(a.target)}
            onChange={(v) => onChange({ target: v, user_id: "", role: v === "papel" ? "manager" : "", sector_id: "" })}
            options={Object.entries(NOTIFY_TEAM_TARGETS).map(([value, label]) => ({ value, label }))}
          />
          {a.target === "usuario" && <Select label="Pessoa" value={s(a.user_id)} onChange={(v) => onChange({ user_id: v })} options={memberOptions} placeholder="Escolha…" />}
          {a.target === "papel" && (
            <Select
              label="Papel"
              value={s(a.role)}
              onChange={(v) => onChange({ role: v })}
              options={[
                { value: "agent", label: "Atendentes, gerentes e admins" },
                { value: "manager", label: "Gerentes e admins" },
                { value: "admin", label: "Só admins" },
              ]}
            />
          )}
          {a.target === "setor" && (
            <Select label="Setor" value={s(a.sector_id)} onChange={(v) => onChange({ sector_id: v })} options={options.sectors.map((x) => ({ value: x.id, label: x.name }))} placeholder="Escolha…" />
          )}
          <div className="sm:col-span-2">
            <TemplateText label="Título do aviso" value={s(a.title)} onChange={(v) => onChange({ title: v })} rows={1} maxLength={200} />
          </div>
          <div className="sm:col-span-2">
            <TemplateText label="Texto (opcional)" value={s(a.body)} onChange={(v) => onChange({ body: v })} rows={2} maxLength={500} />
          </div>
          <p className="text-muted-foreground text-xs sm:col-span-2">Aparece no sino de cada pessoa, com o link para a conversa, o lead ou o contato. Não sai nada para o cliente.</p>
        </div>
      );
    case "followup_start": {
      const manual = options.followupFlows.filter((f) => f.entry_kind === "manual");
      return (
        <div className="grid gap-1.5">
          <Select label="Fluxo (manual)" value={s(a.flow_id)} onChange={(v) => onChange({ flow_id: v })} options={manual.map((f) => ({ value: f.id, label: f.name }))} placeholder="Escolha…" />
          <p className="text-muted-foreground text-xs">
            {manual.length
              ? "Usa a conversa mais recente do contato. Pulado se ele nunca escreveu, já está em um follow-up, pediu STOP ou passou pelo fluxo há menos de 30 dias."
              : "Crie um fluxo de entrada manual em IA → Follow-ups."}
          </p>
        </div>
      );
    }
    case "followup_stop":
      return <p className="text-muted-foreground text-xs">Para o follow-up em andamento do contato, se houver.</p>;
    case "wait":
      return <TextInput label="Minutos" type="number" min={1} max={43200} value={s(a.minutes)} onChange={(v) => onChange({ minutes: Number(v) })} hint="Até 30 dias." />;
  }
}

type DryRun = {
  contact_name: string;
  lead_title: string | null;
  conditions_pass: boolean;
  conditions: { label: string; pass: boolean; actual: string }[];
  actions: { label: string; detail: string }[];
  warnings: string[];
};

function DryRunPanel({ action, draftJson }: { action: FormAction; draftJson: string }) {
  const [state, formAction] = useActionState(action, initialActionState);
  const result = state.ok ? (state.data?.result as DryRun | undefined) : undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Testar com um contato</CardTitle>
        <CardDescription>Mostra o que a regra faria, sem executar nada (nenhuma mensagem sai).</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form action={formAction} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]" noValidate>
          <input type="hidden" name="rule" value={draftJson} />
          <ContactSearch label="Contato" />
          <SubmitButton variant="outline" pendingLabel="Testando…">
            Testar
          </SubmitButton>
        </form>
        <FormError state={state} />
        {result ? (
          <div className="grid gap-3 text-sm" aria-live="polite">
            <p>
              <strong>{result.contact_name}</strong>
              {result.lead_title ? ` · lead “${result.lead_title}”` : " · sem lead aberto"}
            </p>
            {result.conditions.length ? (
              <ul className="grid gap-1">
                {result.conditions.map((c, i) => (
                  <li key={i}>
                    {c.pass ? "✔" : "✘"} {c.label} <span className="text-muted-foreground">(agora: {c.actual})</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className={result.conditions_pass ? "text-primary font-medium" : "text-destructive font-medium"}>
              {result.conditions_pass ? "As condições batem: as ações abaixo rodariam." : "As condições não batem: nada aconteceria."}
            </p>
            <ol className="grid list-decimal gap-1 pl-5">
              {result.actions.map((a, i) => (
                <li key={i}>
                  {a.label}
                  {a.detail ? <span className="text-muted-foreground whitespace-pre-wrap">: {a.detail}</span> : null}
                </li>
              ))}
            </ol>
            {result.warnings.map((w) => (
              <p key={w} className="text-destructive">
                {w}
              </p>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
