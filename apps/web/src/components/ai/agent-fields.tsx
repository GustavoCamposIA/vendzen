import { AI_EFFORT_LABELS, AI_EFFORTS, AI_TOGGLE_TOOLS, AI_TOOL_LABELS, guardrailsOf } from "@vendzen/core";
import { Field, SelectField, TextareaField } from "@/components/form";
import { ModelField } from "./model-field";

/** Provedor da chave de conversa, para a lista de modelos (ADR 0028). */
export type ModelChoices = { options: { id: string; label: string }[]; defaultModel: string | null; providerLabel: string | null };

/** Campos do agente (comportamento na conversa). */
export function AgentSettingsFields({
  sectors,
  initial,
}: {
  sectors: { id: string; name: string }[];
  initial?: {
    name: string;
    description: string;
    handoff_sector_id: string | null;
    silence_hours: number;
    reply_delay_seconds: number;
    max_replies_per_hour: number;
  };
}) {
  return (
    <>
      <Field label="Nome" name="name" required maxLength={80} defaultValue={initial?.name} placeholder="Assistente da clínica" />
      <Field label="Descrição (só para a equipe)" name="description" maxLength={500} defaultValue={initial?.description} />
      <SelectField
        label="Ao passar para humano, vai para o setor"
        name="handoff_sector_id"
        defaultValue={initial?.handoff_sector_id ?? ""}
        placeholder="O setor que a conversa já tem"
        options={sectors.map((s) => ({ value: s.id, label: s.name }))}
        hint="A conversa entra na fila desse setor e o rodízio distribui."
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label="Espera antes de responder (s)"
          name="reply_delay_seconds"
          type="number"
          min={0}
          max={120}
          defaultValue={initial?.reply_delay_seconds ?? 8}
          hint="Junta mensagens seguidas numa resposta só."
        />
        <Field
          label="IA em silêncio após humano (h)"
          name="silence_hours"
          type="number"
          min={1}
          max={720}
          defaultValue={initial?.silence_hours ?? 24}
          hint="Depois que alguém assume."
        />
        <Field
          label="Máx. de respostas por hora"
          name="max_replies_per_hour"
          type="number"
          min={1}
          max={200}
          defaultValue={initial?.max_replies_per_hour ?? 20}
          hint="Por conversa. Protege contra loop com outro robô."
        />
      </div>
    </>
  );
}

/** Campos de uma versão: instruções, modelo, ferramentas e guardrails. */
export function VersionFields({
  initial,
  models,
}: {
  initial?: { system_prompt: string; model: string; effort: string; tools: string[]; guardrails: unknown; notes: string };
  models: ModelChoices;
}) {
  const g = guardrailsOf(initial?.guardrails);
  const tools = initial?.tools ?? [...AI_TOGGLE_TOOLS];
  return (
    <>
      <TextareaField
        label="Instruções do agente"
        name="system_prompt"
        required
        rows={12}
        maxLength={20000}
        defaultValue={initial?.system_prompt}
        placeholder={
          "Você é a recepcionista virtual da Clínica Sorriso.\n\nO que fazemos: clareamento, implantes, ortodontia.\nHorário: seg a sex, 8h às 18h.\nPreços: avaliação gratuita; clareamento a partir de R$ 600.\n\nObjetivo: entender o que a pessoa quer, registrar o interesse e oferecer a avaliação."
        }
        hint="Diga quem o agente é, o que a empresa faz, preços e horários que ele pode informar e o objetivo da conversa. As regras de segurança da plataforma já vêm antes destas instruções."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <ModelField options={models.options} initial={initial?.model ?? models.defaultModel} providerLabel={models.providerLabel} />
        <SelectField
          label="Raciocínio"
          name="effort"
          defaultValue={initial?.effort ?? "low"}
          options={AI_EFFORTS.map((e) => ({ value: e, label: AI_EFFORT_LABELS[e] }))}
        />
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">O que o agente pode fazer no CRM</legend>
        {AI_TOGGLE_TOOLS.map((t) => (
          <label key={t} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="tools"
              value={t}
              defaultChecked={t === "transferir_para_humano" || tools.includes(t)}
              disabled={t === "transferir_para_humano"}
              className="accent-primary mt-0.5 size-4"
            />
            <span>
              <span className="font-medium">{AI_TOOL_LABELS[t].label}</span>
              <span className="text-muted-foreground block text-xs">
                {AI_TOOL_LABELS[t].help}
                {t === "transferir_para_humano" ? " Sempre ligada." : ""}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextareaField
          label="Sites que o agente pode mandar"
          name="allowed_domains"
          rows={3}
          defaultValue={g.allowedDomains.join("\n")}
          placeholder={"clinicasorriso.com.br\nagenda.exemplo.com"}
          hint="Um por linha. Vazio = nenhum link. Resposta com link de fora não é enviada."
        />
        <TextareaField
          label="Termos proibidos"
          name="blocked_terms"
          rows={3}
          defaultValue={g.blockedTerms.join("\n")}
          placeholder={"garantido\n100% de cura"}
          hint="Um por linha. Resposta com o termo não é enviada e vai para humano."
        />
      </div>
      <Field label="Nota da versão (opcional)" name="notes" maxLength={500} defaultValue={initial?.notes} placeholder="O que mudou" />
    </>
  );
}
