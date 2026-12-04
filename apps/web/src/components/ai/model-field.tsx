"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { SELECT_CLASS } from "@/components/form";

const OTHER = "__outro";

/**
 * Modelo do agente (ADR 0028): a lista do provedor da chave em uso e "Outro modelo…", que abre um
 * campo de texto. O valor enviado vai no `model` escondido.
 */
export function ModelField({
  options,
  initial,
  providerLabel,
}: {
  options: { id: string; label: string }[];
  initial: string | null;
  providerLabel: string | null;
}) {
  const known = initial ? options.some((o) => o.id === initial) : false;
  const [choice, setChoice] = useState<string>(known ? initial! : initial || !options.length ? OTHER : options[0]!.id);
  const [custom, setCustom] = useState<string>(known ? "" : (initial ?? ""));
  const value = choice === OTHER ? custom.trim() : choice;

  return (
    <div className="grid gap-1.5">
      <label htmlFor="f-model-choice" className="text-sm font-medium">
        Modelo
      </label>
      {options.length ? (
        <select id="f-model-choice" value={choice} onChange={(e) => setChoice(e.target.value)} className={SELECT_CLASS} aria-describedby="f-model-hint">
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          <option value={OTHER}>Outro modelo…</option>
        </select>
      ) : null}
      {choice === OTHER ? (
        <Input
          id={options.length ? "f-model-other" : "f-model-choice"}
          aria-label={options.length ? "Nome do outro modelo" : undefined}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          required
          maxLength={100}
          pattern="[\w.:/@+\-]+"
          spellCheck={false}
          autoComplete="off"
          placeholder="nome-do-modelo, como o provedor escreve"
          aria-describedby="f-model-hint"
        />
      ) : null}
      <input type="hidden" name="model" value={value} />
      <p id="f-model-hint" className="text-muted-foreground text-xs">
        {providerLabel
          ? `Modelos de ${providerLabel}, a chave de conversa em uso.${options.length ? "" : " A lista aparece depois que a chave for conferida; até lá, digite o nome."}`
          : "Cadastre a chave de IA em Configurações → IA para ver a lista de modelos."}
      </p>
    </div>
  );
}
