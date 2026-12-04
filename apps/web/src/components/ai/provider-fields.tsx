"use client";

import { useEffect, useRef, useState } from "react";
import { AI_PRESET_IDS, AI_PRESETS, type AiPresetId } from "@vendzen/core";
import { Field, SELECT_CLASS } from "@/components/form";

const GROUPS: { label: string; ids: AiPresetId[] }[] = [
  { label: "Prontos", ids: ["anthropic", "openai", "gemini", "aisa"] },
  { label: "Intermediários (gasto não medido)", ids: ["openrouter", "deepseek", "groq", "mistral", "xai"] },
  { label: "Personalizado (gasto não medido)", ids: ["custom_openai", "custom_anthropic"] },
];

const PLACEHOLDERS: Partial<Record<AiPresetId, string>> = {
  anthropic: "sk-ant-…",
  aisa: "sk-aisa-…",
  openai: "sk-…",
  gemini: "AIza…",
  openrouter: "sk-or-…",
};

/** Provedor + endereço (só no personalizado) + chave, no formulário de Configurações → IA (ADR 0028). */
export function ProviderFields({ defaultPreset }: { defaultPreset: AiPresetId }) {
  const [presetId, setPresetId] = useState<AiPresetId>(defaultPreset);
  const preset = AI_PRESETS[presetId];
  const selectRef = useRef<HTMLSelectElement>(null);
  const current = useRef(presetId);
  useEffect(() => {
    current.current = presetId;
  }, [presetId]);

  // O React reinicia o formulário depois de cada envio (até quando a action recusa): o <select>
  // voltaria para a primeira opção sem a tela perceber. O valor enviado vem do campo escondido
  // (que o reinício não muda) e o <select> volta a mostrar a escolha.
  useEffect(() => {
    const form = selectRef.current?.form;
    if (!form) return;
    const onReset = () =>
      setTimeout(() => {
        if (selectRef.current) selectRef.current.value = current.current;
      });
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);
  const custom = preset.baseUrl === null;

  return (
    <>
      <div className="grid gap-1.5">
        <label htmlFor="f-preset" className="text-sm font-medium">
          Provedor
        </label>
        <input type="hidden" name="preset" value={presetId} />
        <select
          ref={selectRef}
          id="f-preset"
          value={presetId}
          onChange={(e) => setPresetId((AI_PRESET_IDS as readonly string[]).includes(e.target.value) ? (e.target.value as AiPresetId) : "anthropic")}
          aria-describedby="f-preset-hint"
          className={SELECT_CLASS}
        >
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.ids.map((id) => (
                <option key={id} value={id}>
                  {AI_PRESETS[id].label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <p id="f-preset-hint" className="text-muted-foreground text-xs">
          {preset.hint}
          {preset.provider === "aisa" ? " O custo em Uso e orçamento é estimado com os preços da Anthropic." : ""}
        </p>
      </div>
      {custom ? (
        <Field
          label="Endereço da API"
          name="base_url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          required
          placeholder={preset.protocol === "anthropic" ? "https://api.exemplo.com" : "https://api.exemplo.com/v1"}
          hint={
            preset.protocol === "anthropic"
              ? "Só https e endereço público. Sem o /v1 no fim: o Vendzen acrescenta /v1/messages."
              : "Só https e endereço público. O Vendzen acrescenta /chat/completions no fim."
          }
        />
      ) : null}
      <Field
        label="Chave de API"
        name="api_key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        required
        placeholder={PLACEHOLDERS[presetId] ?? "Cole a chave aqui"}
        hint="Depois de salva, só os 4 últimos caracteres ficam visíveis."
      />
    </>
  );
}
