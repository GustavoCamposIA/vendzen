"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { FOLLOWUP_AGENDA_EVENTS, FOLLOWUP_END_ACTIONS, FOLLOWUP_ENTRY_KINDS, FOLLOWUP_MAX_STEPS, type FollowupEntryKind } from "@vendzen/core";
import { Check, Select, TemplateText, TextInput } from "@/components/automations/rule-editor";
import { FormError, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { initialActionState, type ActionState } from "@/lib/action-state";

type Stage = { id: string; name: string; is_won: boolean; is_lost: boolean };
export type FlowEditorOptions = {
  pipelines: { id: string; name: string; stages: Stage[] }[];
  lossReasons: { id: string; name: string }[];
  agents: { id: string; name: string }[];
  eventTypes: { id: string; name: string }[];
};

type Step = { mode: "texto"; wait_hours: number; text: string } | { mode: "ia"; wait_hours: number; agent_id: string; instruction: string };
type EndAction = { type: "nada" } | { type: "mover_etapa"; stage_id: string } | { type: "perder"; lost_reason_id: string; note?: string };

export type FlowDraft = {
  name: string;
  description: string;
  entry_kind: FollowupEntryKind;
  entry_params: Record<string, unknown>;
  steps: Step[];
  smart_time: boolean;
  end_action: EndAction;
};

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

export const EMPTY_FLOW: FlowDraft = {
  name: "",
  description: "",
  entry_kind: "silencio",
  entry_params: { hours: 48 },
  steps: [{ mode: "texto", wait_hours: 0, text: "Oi, {{contato.primeiro_nome}}! Conseguiu ver a nossa última mensagem? Fico à disposição." }],
  smart_time: false,
  end_action: { type: "nada" },
};

const DEFAULT_PARAMS: Record<FollowupEntryKind, Record<string, unknown>> = {
  silencio: { hours: 48 },
  etapa: { stage_id: "", stop_on_leave: true },
  manual: {},
  agenda: { events: ["nao_compareceu", "cancelada"] },
};

/** Tira ids vazios (o esquema recusa "" em uuid). */
function clean(flow: FlowDraft): FlowDraft {
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== undefined && v !== null));
  const end = flow.end_action.type === "perder" && !flow.end_action.note ? { type: "perder" as const, lost_reason_id: flow.end_action.lost_reason_id } : flow.end_action;
  return { ...flow, entry_params: strip(flow.entry_params), end_action: end };
}

function pathLabel(path: string): string {
  const [head, a] = path.split(".");
  if (head === "steps" && a !== undefined) return `Passo ${Number(a) + 1}`;
  return { name: "Nome", entry_params: "Entrada", end_action: "Fim do fluxo", steps: "Passos" }[head ?? ""] ?? head ?? "Fluxo";
}

function waitLabel(i: number) {
  return i === 0 ? "Esperar antes do 1º passo (horas)" : "Esperar depois do passo anterior (horas)";
}

export function FlowEditor({
  flowId,
  initial,
  options,
  saveAction,
  simulate,
}: {
  flowId?: string;
  initial: FlowDraft;
  options: FlowEditorOptions;
  saveAction: FormAction;
  simulate: FormAction;
}) {
  const router = useRouter();
  const [flow, setFlow] = useState<FlowDraft>(initial);
  const [state, formAction] = useActionState(saveAction, initialActionState);

  useEffect(() => {
    if (!state.ok) return;
    if (state.message) toast.success(state.message);
    const id = state.data?.id as string | undefined;
    if (!flowId && id) router.push(`/ia/follow-ups/${id}`);
  }, [state, flowId, router]);

  const set = <K extends keyof FlowDraft>(k: K, v: FlowDraft[K]) => setFlow((f) => ({ ...f, [k]: v }));
  const setParam = (k: string, v: unknown) => setFlow((f) => ({ ...f, entry_params: { ...f.entry_params, [k]: v } }));
  const setStep = (i: number, s: Step) => setFlow((f) => ({ ...f, steps: f.steps.map((x, j) => (j === i ? s : x)) }));
  const move = (i: number, d: -1 | 1) =>
    setFlow((f) => {
      const steps = [...f.steps];
      [steps[i], steps[i + d]] = [steps[i + d]!, steps[i]!];
      return { ...f, steps };
    });

  const allStages = options.pipelines.flatMap((p) => p.stages.map((s) => ({ ...s, pipeline: p.name, pipeline_id: p.id })));
  const openStages = (pipelineId?: unknown) =>
    allStages.filter((s) => !s.is_won && !s.is_lost && (!pipelineId || s.pipeline_id === pipelineId)).map((s) => ({ value: s.id, label: pipelineId ? s.name : `${s.pipeline} → ${s.name}` }));
  const agentOptions = options.agents.map((a) => ({ value: a.id, label: a.name }));
  const p = flow.entry_params;
  const str = (v: unknown) => (v == null ? "" : String(v));
  const draftJson = JSON.stringify(clean(flow));

  return (
    <div className="grid gap-6">
      <form action={formAction} className="grid gap-6" noValidate>
        {flowId ? <input type="hidden" name="id" value={flowId} /> : null}
        <input type="hidden" name="flow" value={draftJson} />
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
            <TextInput label="Nome" value={flow.name} onChange={(v) => set("name", v)} maxLength={80} required />
            <TextInput label="Descrição (opcional)" value={flow.description} onChange={(v) => set("description", v)} maxLength={500} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Quem entra</CardTitle>
            <CardDescription>Só contatos que já mandaram mensagem. Ninguém entra em dois follow-ups ao mesmo tempo, nem no mesmo fluxo de novo antes de 30 dias.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Select
              label="Entrada"
              value={flow.entry_kind}
              onChange={(v) => setFlow((f) => ({ ...f, entry_kind: v as FollowupEntryKind, entry_params: DEFAULT_PARAMS[v as FollowupEntryKind] }))}
              options={Object.entries(FOLLOWUP_ENTRY_KINDS).map(([value, label]) => ({ value, label }))}
              className="sm:col-span-2"
            />
            {flow.entry_kind === "silencio" ? (
              <>
                <TextInput
                  label="Horas sem resposta do cliente"
                  type="number"
                  min={1}
                  max={720}
                  value={str(p.hours)}
                  onChange={(v) => setParam("hours", Number(v))}
                  hint="Conta da última mensagem da empresa que ficou sem resposta."
                />
                <Select label="Só conversas do agente de IA" value={str(p.agent_id)} onChange={(v) => setParam("agent_id", v)} options={agentOptions} placeholder="Qualquer conversa" />
                <Select label="Só leads do funil" value={str(p.pipeline_id)} onChange={(v) => setFlow((f) => ({ ...f, entry_params: { ...f.entry_params, pipeline_id: v, stage_id: "" } }))} options={options.pipelines.map((x) => ({ value: x.id, label: x.name }))} placeholder="Qualquer funil (ou sem lead)" />
                <Select label="Só leads na etapa" value={str(p.stage_id)} onChange={(v) => setParam("stage_id", v)} options={openStages(p.pipeline_id)} placeholder="Qualquer etapa" />
              </>
            ) : null}
            {flow.entry_kind === "etapa" ? (
              <>
                <Select label="Etapa do funil" value={str(p.stage_id)} onChange={(v) => setParam("stage_id", v)} options={openStages()} placeholder="Escolha…" />
                <div className="grid content-end">
                  <Check label="Parar se o lead sair da etapa" checked={p.stop_on_leave !== false} onChange={(v) => setParam("stop_on_leave", v)} />
                </div>
              </>
            ) : null}
            {flow.entry_kind === "agenda" ? (
              <>
                <div className="grid gap-2">
                  {Object.entries(FOLLOWUP_AGENDA_EVENTS).map(([value, label]) => {
                    const events = Array.isArray(p.events) ? (p.events as string[]) : [];
                    return (
                      <Check
                        key={value}
                        label={label}
                        checked={events.includes(value)}
                        onChange={(v) => setParam("events", v ? [...events.filter((e) => e !== value), value] : events.filter((e) => e !== value))}
                      />
                    );
                  })}
                </div>
                <Select
                  label="Só do tipo de reunião"
                  value={str(p.event_type_id)}
                  onChange={(v) => setParam("event_type_id", v)}
                  options={options.eventTypes.map((t) => ({ value: t.id, label: t.name }))}
                  placeholder="Qualquer tipo"
                />
                <p className="text-muted-foreground text-sm sm:col-span-2">Para sozinho quando o cliente marca um novo horário. Ideal para recuperar quem faltou ou desmarcou.</p>
              </>
            ) : null}
            {flow.entry_kind === "manual" ? (
              <p className="text-muted-foreground text-sm sm:col-span-2">A equipe inicia pelo painel da conversa, ou uma automação inicia com a ação “Iniciar follow-up”.</p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Passos</CardTitle>
            <CardDescription>
              Até {FOLLOWUP_MAX_STEPS} mensagens. Para sozinho quando o cliente responde, quando alguém da equipe escreve (fluxos de silêncio), com STOP, ou se o lead é ganho ou perdido.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ol className="grid gap-4">
              {flow.steps.map((s, i) => (
                <li key={i} className="grid gap-3 rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">Passo {i + 1}</p>
                    <div className="flex gap-1">
                      <Button type="button" size="icon" variant="ghost" aria-label={`Subir o passo ${i + 1}`} disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowUpIcon />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={`Descer o passo ${i + 1}`} disabled={i === flow.steps.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Remover o passo ${i + 1}`}
                        disabled={flow.steps.length === 1}
                        onClick={() => setFlow((f) => ({ ...f, steps: f.steps.filter((_, j) => j !== i) }))}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <TextInput label={waitLabel(i)} type="number" min={i === 0 ? 0 : 1} max={720} value={s.wait_hours} onChange={(v) => setStep(i, { ...s, wait_hours: Number(v) })} />
                    <Select
                      label="Quem escreve"
                      value={s.mode}
                      onChange={(v) =>
                        setStep(i, v === "ia" ? { mode: "ia", wait_hours: s.wait_hours, agent_id: options.agents[0]?.id ?? "", instruction: "" } : { mode: "texto", wait_hours: s.wait_hours, text: "" })
                      }
                      options={[
                        { value: "texto", label: "Texto fixo (com variáveis)" },
                        { value: "ia", label: "Agente de IA (lê a conversa)" },
                      ]}
                    />
                  </div>
                  {s.mode === "texto" ? (
                    <TemplateText label="Mensagem" value={s.text} onChange={(v) => setStep(i, { ...s, text: v })} maxLength={1000} />
                  ) : (
                    <div className="grid gap-3">
                      <Select label="Agente" value={s.agent_id} onChange={(v) => setStep(i, { ...s, agent_id: v })} options={agentOptions} placeholder="Escolha…" />
                      <StepInstruction value={s.instruction} onChange={(v) => setStep(i, { ...s, instruction: v })} index={i} />
                      <p className="text-muted-foreground text-xs">
                        O agente lê a conversa e escreve 1 ou 2 balões seguindo a instrução, com os mesmos guardrails das respostas. Se a conversa mostra que o cliente não quer contato, ele encerra o follow-up sem mandar nada. Usa a chave e o orçamento de IA da empresa.
                      </p>
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {flow.steps.length < FOLLOWUP_MAX_STEPS ? (
              <div>
                <Button type="button" variant="outline" size="sm" onClick={() => setFlow((f) => ({ ...f, steps: [...f.steps, { mode: "texto", wait_hours: 48, text: "" }] }))}>
                  <PlusIcon /> Adicionar passo
                </Button>
              </div>
            ) : null}
            <Check label="Horário inteligente: mandar na hora em que o contato costuma responder (adia até 24 h)" checked={flow.smart_time} onChange={(v) => set("smart_time", v)} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Se ninguém responder</CardTitle>
            <CardDescription>24 h depois do último passo sem resposta, o follow-up termina e faz isto.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Select
              label="No fim"
              value={flow.end_action.type}
              onChange={(v) => set("end_action", v === "mover_etapa" ? { type: "mover_etapa", stage_id: "" } : v === "perder" ? { type: "perder", lost_reason_id: "" } : { type: "nada" })}
              options={Object.entries(FOLLOWUP_END_ACTIONS).map(([value, label]) => ({ value, label }))}
            />
            {flow.end_action.type === "mover_etapa" ? (
              <Select
                label="Etapa"
                value={flow.end_action.stage_id}
                onChange={(v) => set("end_action", { type: "mover_etapa", stage_id: v })}
                options={allStages.filter((s) => !s.is_lost).map((s) => ({ value: s.id, label: `${s.pipeline} → ${s.name}` }))}
                placeholder="Escolha…"
              />
            ) : null}
            {flow.end_action.type === "perder" ? (
              <>
                <Select
                  label="Motivo da perda"
                  value={flow.end_action.lost_reason_id}
                  onChange={(v) => set("end_action", { ...(flow.end_action as Extract<EndAction, { type: "perder" }>), lost_reason_id: v })}
                  options={options.lossReasons.map((r) => ({ value: r.id, label: r.name }))}
                  placeholder="Escolha…"
                />
                <TextInput
                  label="Nota (opcional)"
                  value={flow.end_action.note ?? ""}
                  onChange={(v) => set("end_action", { ...(flow.end_action as Extract<EndAction, { type: "perder" }>), note: v })}
                  maxLength={500}
                />
              </>
            ) : null}
            <p className="text-muted-foreground text-xs sm:col-span-2">Sem lead aberto, só termina. A equipe recebe um aviso quando o cliente responde.</p>
          </CardContent>
        </Card>

        <div className="flex justify-end">
          <SubmitButton pendingLabel="Salvando…">{flowId ? "Salvar fluxo" : "Criar fluxo (pausado)"}</SubmitButton>
        </div>
      </form>

      <SimulationPanel action={simulate} draftJson={draftJson} />
    </div>
  );
}

function StepInstruction({ value, onChange, index }: { value: string; onChange: (v: string) => void; index: number }) {
  const id = `followup-instruction-${index}`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Instrução para a IA</Label>
      <Textarea
        id={id}
        rows={3}
        maxLength={1000}
        value={value}
        placeholder="Ex.: retome o orçamento que ficou parado e pergunte se ficou alguma dúvida."
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

type Simulation = {
  start_label: string;
  steps: { number: number; mode: "texto" | "ia"; at: string; text: string }[];
  end: { at: string; label: string };
  notes: string[];
};

function SimulationPanel({ action, draftJson }: { action: FormAction; draftJson: string }) {
  const [state, formAction] = useActionState(action, initialActionState);
  const result = state.ok ? (state.data?.result as Simulation | undefined) : undefined;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Simular</CardTitle>
        <CardDescription>Mostra quando cada passo sairia e o texto, com dados de exemplo. Nada é enviado.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form action={formAction} noValidate>
          <input type="hidden" name="flow" value={draftJson} />
          <SubmitButton variant="outline" pendingLabel="Simulando…">
            Simular
          </SubmitButton>
        </form>
        <FormError state={state} />
        {result ? (
          <div className="grid gap-3 text-sm" aria-live="polite">
            <p>{result.start_label}</p>
            <ol className="grid gap-2">
              {result.steps.map((s) => (
                <li key={s.number} className="rounded-md border p-2">
                  <p className="font-medium">
                    Passo {s.number} · {s.at}
                    {s.mode === "ia" ? " · IA" : ""}
                  </p>
                  <p className="text-muted-foreground whitespace-pre-wrap">{s.text}</p>
                </li>
              ))}
            </ol>
            <p>
              <span className="font-medium">{result.end.at}</span> · {result.end.label}
            </p>
            {result.notes.map((n) => (
              <p key={n} className="text-muted-foreground text-xs">
                {n}
              </p>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
