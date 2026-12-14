import { SKILL_LIMITS } from "@vendzen/core";
import { Field, SelectField, TextareaField } from "@/components/form";
import type { SkillRow } from "@/server/services/skills";

/** Campos da habilidade (criar e editar). */
export function SkillFields({ skill }: { skill?: SkillRow }) {
  const k = skill?.id ?? "nova";
  return (
    <div className="grid gap-3">
      {skill ? <input type="hidden" name="id" value={skill.id} /> : null}
      <Field id={`sk-name-${k}`} label="Nome" name="name" defaultValue={skill?.name} maxLength={SKILL_LIMITS.nameMax} placeholder="Falar de preço" />
      <Field
        id={`sk-desc-${k}`}
        label="Para que serve (opcional)"
        name="description"
        defaultValue={skill?.description ?? ""}
        maxLength={SKILL_LIMITS.descriptionMax}
        placeholder="Quando o cliente pergunta valor."
      />
      <TextareaField
        id={`sk-ins-${k}`}
        label="Instruções"
        name="instructions"
        defaultValue={skill?.instructions ?? ""}
        maxLength={SKILL_LIMITS.instructionsMax}
        rows={8}
        placeholder={"- Diga o preço do catálogo.\n- Ofereça o parcelamento.\n- Nunca dê desconto."}
        hint="Escreva como fala com o agente: o que fazer e o que não fazer nessa situação."
      />
      {skill ? (
        <SelectField
          id={`sk-active-${k}`}
          label="Situação"
          name="active"
          options={[
            { value: "true", label: "Ativa (entra no prompt dos agentes que usam)" },
            { value: "false", label: "Desativada (sai do prompt, a escolha nos agentes fica)" },
          ]}
          defaultValue={skill.active ? "true" : "false"}
        />
      ) : null}
    </div>
  );
}
