"use client";

import { useEffect, useId, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field } from "@/components/form";
import { formatPhone } from "@leadify/core";
import { searchCompaniesAction, searchContactsAction } from "@/app/(app)/crm/actions";

type Option = { id: string; name: string; phone_e164?: string | null; email?: string | null };

/** Busca com atraso + lista de resultados acessível (listbox simples). */
function useSearch(q: string, search: (q: string) => Promise<Option[]>) {
  const [results, setResults] = useState<Option[]>([]);
  const active = q.trim().length >= 2;
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const t = setTimeout(async () => {
      const r = await search(q).catch(() => []);
      if (alive) setResults(r);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, search, active]);
  return active ? results : [];
}

function SearchBox({
  label,
  name,
  search,
  initial,
  placeholder,
  onChange,
}: {
  label: string;
  name: string;
  search: (q: string) => Promise<Option[]>;
  initial?: Option | null;
  placeholder?: string;
  onChange?: (o: Option | null) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState<Option | null>(initial ?? null);
  const [q, setQ] = useState("");
  const results = useSearch(q, search);
  const hiddenRef = useRef<HTMLInputElement>(null);

  // Formulário resetado após sucesso (ActionForm resetOnSuccess): volta ao estado inicial.
  useEffect(() => {
    const form = hiddenRef.current?.form;
    if (!form) return;
    const onReset = () => {
      setSelected(initial ?? null);
      setQ("");
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [initial]);

  const choose = (o: Option | null) => {
    setSelected(o);
    setQ("");
    onChange?.(o);
  };

  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <input ref={hiddenRef} type="hidden" name={name} value={selected?.id ?? ""} />
      {selected ? (
        <div className="flex h-8 items-center justify-between rounded-lg border px-2.5 text-sm">
          <span className="truncate">
            {selected.name}
            {selected.phone_e164 ? <span className="text-muted-foreground"> · {formatPhone(selected.phone_e164)}</span> : null}
          </span>
          <Button type="button" variant="ghost" size="icon" className="size-6" onClick={() => choose(null)} aria-label={`Remover ${selected.name}`}>
            <XIcon />
          </Button>
        </div>
      ) : (
        <div className="relative">
          <Input
            id={id}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={placeholder ?? "Digite para buscar…"}
            autoComplete="off"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={`${id}-list`}
          />
          {results.length ? (
            <ul id={`${id}-list`} role="listbox" className="bg-popover absolute z-50 mt-1 max-h-56 w-full overflow-auto rounded-lg border p-1 shadow-md">
              {results.map((r) => (
                <li key={r.id} role="option" aria-selected={false}>
                  <button
                    type="button"
                    className="hover:bg-accent w-full rounded px-2 py-1.5 text-left text-sm"
                    onClick={() => choose(r)}
                  >
                    {r.name}
                    <span className="text-muted-foreground text-xs">
                      {r.phone_e164 ? ` · ${formatPhone(r.phone_e164)}` : ""}
                      {r.email ? ` · ${r.email}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Contato existente (busca) ou novo (nome/telefone/e-mail) — campos contact_id / contact_*. */
export function ContactPicker({ initial }: { initial?: Option | null }) {
  const [mode, setMode] = useState<"existing" | "new">(initial ? "existing" : "new");
  return (
    <fieldset className="grid gap-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Contato</legend>
      <div className="flex gap-4 text-sm" role="radiogroup" aria-label="Origem do contato">
        <label className="flex items-center gap-1.5">
          <input type="radio" name="contact_mode" checked={mode === "new"} onChange={() => setMode("new")} /> Novo contato
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="contact_mode" checked={mode === "existing"} onChange={() => setMode("existing")} /> Já cadastrado
        </label>
      </div>
      {mode === "existing" ? (
        <SearchBox label="Buscar contato" name="contact_id" search={searchContactsAction} initial={initial} placeholder="Nome, telefone, e-mail ou CPF" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <input type="hidden" name="contact_id" value="" />
          <Field label="Nome" name="contact_name" required />
          <Field label="Telefone" name="contact_phone" inputMode="tel" placeholder="(11) 98765-4321" />
          <Field label="E-mail" name="contact_email" type="email" />
        </div>
      )}
    </fieldset>
  );
}

export function CompanyPicker({ initial, label = "Empresa (opcional)" }: { initial?: Option | null; label?: string }) {
  return <SearchBox label={label} name="company_id" search={searchCompaniesAction} initial={initial} placeholder="Nome ou CNPJ" />;
}

/** Busca de contato só com hidden `name` (vincular pessoa à empresa, juntar contatos). */
export function ContactSearch({ name = "contact_id", label = "Contato" }: { name?: string; label?: string }) {
  return <SearchBox label={label} name={name} search={searchContactsAction} />;
}
