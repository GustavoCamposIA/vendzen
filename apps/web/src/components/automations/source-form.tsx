"use client";

import { useActionState, useEffect, useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { CAPTURE_TEMPLATES } from "@leadify/core";
import { Field, FormError, SELECT_CLASS, SubmitButton, TextareaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { RevealOnce } from "./shared";

export type SourceOptions = {
  pipelines: { id: string; name: string; stages: { id: string; name: string; is_lost: boolean }[] }[];
  members: { id: string; name: string }[];
};

export type SourceInitial = {
  id: string;
  name: string;
  kind: "formulario" | "webhook";
  template: string;
  pipeline_id: string;
  stage_id: string;
  lead_mode: "reaproveitar_aberto" | "sempre_novo";
  owner_mode: "nenhum" | "fixo" | "rodizio";
  owner_user_id: string | null;
  owner_pool: string[];
  tags: string[];
  legal_basis: "consentimento" | "legitimo_interesse";
  consent_text: string;
  active: boolean;
  require_hmac: boolean;
};

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

function NativeSelect({ label, name, value, onChange, options, defaultValue }: {
  label: string;
  name: string;
  value?: string;
  onChange?: (v: string) => void;
  defaultValue?: string;
  options: { value: string; label: string }[];
}) {
  const id = `src-${name}`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        name={name}
        className={SELECT_CLASS}
        {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Campos da fonte (criar e editar). */
export function SourceFields({ options, initial }: { options: SourceOptions; initial?: SourceInitial }) {
  const [kind, setKind] = useState(initial?.kind ?? "formulario");
  const [pipelineId, setPipelineId] = useState(initial?.pipeline_id ?? options.pipelines[0]?.id ?? "");
  const [ownerMode, setOwnerMode] = useState(initial?.owner_mode ?? "nenhum");
  const [legal, setLegal] = useState(initial?.legal_basis ?? "consentimento");
  const stages = (options.pipelines.find((p) => p.id === pipelineId)?.stages ?? []).filter((s) => !s.is_lost);

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome" name="name" required maxLength={80} defaultValue={initial?.name} placeholder="Formulário do site" />
        <NativeSelect
          label="Tipo"
          name="kind"
          value={kind}
          onChange={(v) => setKind(v as "formulario" | "webhook")}
          options={[
            { value: "formulario", label: "Formulário no meu site (HTML pronto)" },
            { value: "webhook", label: "Webhook de outra ferramenta" },
          ]}
        />
      </div>
      {kind === "webhook" ? (
        <NativeSelect
          label="De onde vem"
          name="template"
          defaultValue={initial?.template ?? "generico"}
          options={Object.entries(CAPTURE_TEMPLATES)
            .filter(([k]) => k !== "formulario_leadify")
            .map(([value, label]) => ({ value, label }))}
        />
      ) : (
        <input type="hidden" name="template" value="formulario_leadify" />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <NativeSelect label="Funil" name="pipeline_id" value={pipelineId} onChange={setPipelineId} options={options.pipelines.map((p) => ({ value: p.id, label: p.name }))} />
        <NativeSelect
          key={pipelineId}
          label="Etapa de entrada"
          name="stage_id"
          defaultValue={initial && initial.pipeline_id === pipelineId ? initial.stage_id : stages[0]?.id}
          options={stages.map((s) => ({ value: s.id, label: s.name }))}
        />
      </div>
      <NativeSelect
        label="Se o contato já tem lead aberto nesse funil"
        name="lead_mode"
        defaultValue={initial?.lead_mode ?? "reaproveitar_aberto"}
        options={[
          { value: "reaproveitar_aberto", label: "Usar o lead aberto (soma tags e anota a mensagem)" },
          { value: "sempre_novo", label: "Criar outro lead" },
        ]}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <NativeSelect
          label="Responsável pelo lead novo"
          name="owner_mode"
          value={ownerMode}
          onChange={(v) => setOwnerMode(v as "nenhum" | "fixo" | "rodizio")}
          options={[
            { value: "nenhum", label: "O dono do contato (ou ninguém)" },
            { value: "fixo", label: "Sempre a mesma pessoa" },
            { value: "rodizio", label: "Rodízio entre pessoas" },
          ]}
        />
        {ownerMode === "fixo" ? (
          <NativeSelect label="Pessoa" name="owner_user_id" defaultValue={initial?.owner_user_id ?? options.members[0]?.id} options={options.members.map((m) => ({ value: m.id, label: m.name }))} />
        ) : null}
      </div>
      {ownerMode === "rodizio" ? (
        <fieldset className="grid gap-1.5">
          <legend className="text-sm font-medium">Quem entra no rodízio</legend>
          <div className="flex flex-wrap gap-3">
            {options.members.map((m) => (
              <label key={m.id} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" name="owner_pool" value={m.id} defaultChecked={initial?.owner_pool.includes(m.id)} /> {m.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <Field label="Tags" name="tags" defaultValue={initial?.tags.join(", ")} placeholder="site, campanha-natal" hint="Separadas por vírgula. Vão no contato e no lead." />
      <div className="grid gap-4 sm:grid-cols-2">
        <NativeSelect
          label="Base legal (LGPD)"
          name="legal_basis"
          value={legal}
          onChange={(v) => setLegal(v as "consentimento" | "legitimo_interesse")}
          options={[
            { value: "consentimento", label: "Consentimento" },
            { value: "legitimo_interesse", label: "Legítimo interesse" },
          ]}
        />
      </div>
      <TextareaField
        label={legal === "consentimento" ? "Texto do consentimento" : "Justificativa do legítimo interesse"}
        name="consent_text"
        rows={2}
        maxLength={1000}
        defaultValue={initial?.consent_text ?? (legal === "consentimento" ? "Aceito receber contato por WhatsApp e e-mail sobre minha solicitação." : "")}
        hint={kind === "formulario" ? "No formulário pronto vira a caixa de seleção obrigatória. Fica gravado no contato com a data." : "Fica gravado no contato com a data e a fonte."}
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="require_hmac" defaultChecked={initial?.require_hmac} className="size-4" />
        Exigir assinatura (X-Leadify-Signature: HMAC-SHA256 do corpo) — para ferramentas que assinam, como n8n
      </label>
      {initial ? (
        <>
          <input type="hidden" name="active_present" value="1" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="active" defaultChecked={initial.active} className="size-4" /> Ativa (desativada, a URL responde 410)
          </label>
        </>
      ) : null}
    </div>
  );
}

/** Editar a fonte. Se ligar a assinatura agora, o segredo novo aparece uma vez abaixo do botão. */
export function SourceEditForm({ options, initial, action }: { options: SourceOptions; initial: SourceInitial; action: FormAction }) {
  const [state, formAction] = useActionState(action, initialActionState);
  useEffect(() => {
    if (state.ok && state.message) toast.success(state.message);
  }, [state]);
  const secret = state.ok && state.data?.secret ? String(state.data.secret) : null;
  return (
    <form action={formAction} className="grid gap-4" noValidate>
      <FormError state={state} />
      <input type="hidden" name="id" value={initial.id} />
      <SourceFields options={options} initial={initial} />
      <SubmitButton className="w-fit">Salvar fonte</SubmitButton>
      {secret ? (
        <RevealOnce
          title="Segredo de assinatura criado"
          description="Configure na ferramenta: ela deve mandar X-Leadify-Signature com o HMAC-SHA256 do corpo. Não aparece de novo."
          items={[{ label: "Segredo", value: secret }]}
        />
      ) : null}
    </form>
  );
}

/** "Nova fonte": cria e mostra a URL (e o formulário) uma única vez, no próprio diálogo. */
export function CreateSourceDialog({ options, action }: { options: SourceOptions; action: FormAction }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> Nova fonte
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Nova fonte de captação</DialogTitle>
          <DialogDescription>Cada fonte ganha uma URL secreta. Tudo que chegar nela vira contato e lead, sem duplicar.</DialogDescription>
        </DialogHeader>
        {open ? <CreateSourceForm options={options} action={action} onClose={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CreateSourceForm({ options, action, onClose }: { options: SourceOptions; action: FormAction; onClose: () => void }) {
  const [state, formAction] = useActionState(action, initialActionState);
  const created = state.ok && state.data ? state.data : null;

  if (created) {
    return (
      <div className="grid max-h-[70vh] gap-4 overflow-y-auto">
        <RevealOnce
          title="Fonte criada: copie a URL agora"
          description="Por segurança guardamos só um resumo dela. Se perder, gere outra URL na lista (a antiga para de funcionar)."
          items={[
            { label: "URL (POST)", value: String(created.url) },
            ...(created.form_html ? [{ label: "Formulário HTML para colar no site", value: String(created.form_html), multiline: true }] : []),
            ...(created.secret ? [{ label: "Segredo de assinatura", value: String(created.secret) }] : []),
          ]}
        />
        <Button type="button" onClick={onClose} className="w-fit">
          Pronto
        </Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="grid max-h-[70vh] gap-4 overflow-y-auto p-0.5" noValidate>
      <FormError state={state} />
      <SourceFields options={options} />
      <div className="bg-muted sticky bottom-0 flex justify-end rounded-lg p-3">
        <SubmitButton pendingLabel="Criando…">Criar fonte</SubmitButton>
      </div>
    </form>
  );
}
