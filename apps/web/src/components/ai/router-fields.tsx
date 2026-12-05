import { Field, SelectField, TextareaField } from "@/components/form";
import { Badge } from "@/components/ui/badge";

type AgentOption = { id: string; name: string; description: string; status: string; published_version_id: string | null };

/**
 * Campos da triagem (Fase 11b): nome, agentes que fazem parte, reserva, modelo e instruções.
 * Usado no "Nova triagem" e na ficha.
 */
export function RouterFields({
  agents,
  models,
  initial,
}: {
  agents: AgentOption[];
  models: { options: { id: string; label: string }[]; cheapModel: string | null };
  initial?: { name: string; status: string; model: string | null; instructions: string; fallback_agent_id: string; member_ids: string[] };
}) {
  const ready = (a: AgentOption) => a.status === "active" && a.published_version_id !== null;
  return (
    <div className="grid gap-4">
      <Field label="Nome" name="name" required maxLength={80} defaultValue={initial?.name} placeholder="Ex.: Triagem da recepção" />

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Agentes que fazem parte</legend>
        <p className="text-muted-foreground -mt-1 text-xs">
          A triagem lê o “O que este agente atende” de cada um para escolher. Marque pelo menos dois.
        </p>
        {agents.map((a) => (
          <label key={a.id} className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
            <input
              type="checkbox"
              name="member_ids"
              value={a.id}
              defaultChecked={initial?.member_ids.includes(a.id)}
              className="mt-0.5 size-4 accent-[var(--primary)]"
            />
            <span className="grid gap-0.5">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {a.name}
                {ready(a) ? null : <Badge variant="warning">Não recebe agora</Badge>}
              </span>
              <span className="text-muted-foreground text-xs">{a.description || "Sem “O que este agente atende”: preencha na ficha do agente."}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <SelectField
        label="Agente reserva"
        name="fallback_agent_id"
        required
        defaultValue={initial?.fallback_agent_id ?? ""}
        placeholder="Escolha o reserva"
        hint="Responde quando ainda não dá para saber o assunto e quando a triagem falha. A triagem tenta de novo nas próximas mensagens (até 3)."
        options={agents.map((a) => ({ value: a.id, label: ready(a) ? a.name : `${a.name} (não recebe agora)` }))}
      />

      <Field
        label="Modelo da triagem (opcional)"
        name="model"
        maxLength={120}
        list="router-models"
        defaultValue={initial?.model ?? ""}
        placeholder={models.cheapModel ? `Em branco: ${models.cheapModel}` : "Em branco: o modelo do agente reserva"}
        hint="Um modelo barato e rápido basta: a triagem só lê as mensagens e escolhe."
      />
      <datalist id="router-models">
        {models.options.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </datalist>

      <TextareaField
        label="Instruções extras (opcional)"
        name="instructions"
        maxLength={2000}
        rows={3}
        defaultValue={initial?.instructions ?? ""}
        placeholder="Ex.: Quem fala de implante é com vendas."
      />

      {initial ? (
        <SelectField
          label="Situação"
          name="status"
          defaultValue={initial.status}
          options={[
            { value: "active", label: "Ativa" },
            { value: "paused", label: "Pausada: conversas novas ficam com o reserva" },
          ]}
        />
      ) : null}
    </div>
  );
}
