"use client";

import { useId, useMemo, useState } from "react";
import { CAPTURE_FIELDS, extractCapture, flattenPayload, parseFormBody, type CaptureTemplate } from "@leadify/core";
import { ActionForm, SubmitButton } from "@/components/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ActionState } from "@/lib/action-state";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

const EXAMPLE = { nome: "Maria Souza", telefone: "(11) 98765-4321", email: "maria@exemplo.com", mensagem: "Quero um orçamento", utm_source: "google" };

function parseSample(text: string): { body: unknown; error: string | null } {
  const t = text.trim();
  if (!t) return { body: {}, error: null };
  try {
    return { body: JSON.parse(t), error: null };
  } catch {
    if (t.includes("=") && !t.includes("{")) return { body: parseFormBody(t), error: null };
    return { body: {}, error: "Não é JSON válido (nem formulário a=1&b=2)." };
  }
}

/**
 * Mapeamento caminho no payload → campo do Leadify, com prévia ao vivo do que seria extraído.
 * O exemplo começa pelo último corpo recebido (se houver); dá para colar outro.
 */
export function MappingEditor({
  sourceId,
  template,
  mapping,
  sample,
  customKeys,
  action,
}: {
  sourceId: string;
  template: CaptureTemplate;
  mapping: Record<string, string>;
  sample: unknown;
  customKeys: { key: string; label: string }[];
  action: FormAction;
}) {
  const listId = useId();
  const [text, setText] = useState(() => JSON.stringify(sample ?? EXAMPLE, null, 2));
  const [map, setMap] = useState<Record<string, string>>(mapping ?? {});
  const { body, error } = parseSample(text);
  const paths = useMemo(() => flattenPayload(body).map((l) => l.path), [body]);
  const preview = useMemo(() => extractCapture(body, map, template), [body, map, template]);
  const targets: [string, string][] = [...Object.entries(CAPTURE_FIELDS), ...customKeys.map((c) => [`custom.${c.key}`, `Campo: ${c.label}`] as [string, string])];

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="grid content-start gap-2">
        <Label htmlFor={`${listId}-sample`}>Exemplo do que a ferramenta manda</Label>
        <Textarea id={`${listId}-sample`} value={text} onChange={(e) => setText(e.target.value)} rows={14} className="font-mono text-xs" />
        {error ? <p className="text-destructive text-xs">{error}</p> : null}
        <p className="text-muted-foreground text-xs">
          {sample ? "Preenchido com o último recebimento desta fonte (guardado por 30 dias)." : "Ainda não chegou nada: este é um exemplo. Envie um teste pela ferramenta e recarregue."}
        </p>
        <datalist id={listId}>
          {paths.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
      </div>
      <ActionForm action={action} className="grid content-start gap-3">
        <input type="hidden" name="id" value={sourceId} />
        <input type="hidden" name="template" value={template} />
        <input type="hidden" name="mapping" value={JSON.stringify(Object.fromEntries(Object.entries(map).filter(([, v]) => v.trim())))} />
        <p className="text-muted-foreground text-sm">
          Em branco, o Leadify procura sozinho (nome, telefone, e-mail, utm_*…). Preencha só o que ele não achar: o caminho do campo no exemplo, como <code>dados.whatsapp</code> ou{" "}
          <code>leads[0].email</code>.
        </p>
        <div className="grid gap-2">
          {targets.map(([key, label]) => {
            const value = preview[key as keyof typeof preview];
            const shown = key.startsWith("custom.") ? preview.custom[key.slice(7)] : key.startsWith("utm_") ? preview.utm[key as keyof typeof preview.utm] : Array.isArray(value) ? value.join(", ") : (value as string | null);
            return (
              <div key={key} className="grid items-center gap-2 sm:grid-cols-[10rem_1fr_1fr]">
                <Label htmlFor={`${listId}-${key}`} className="text-sm">
                  {label}
                </Label>
                <Input
                  id={`${listId}-${key}`}
                  list={listId}
                  value={map[key] ?? ""}
                  onChange={(e) => setMap((m) => ({ ...m, [key]: e.target.value }))}
                  placeholder="automático"
                  className="font-mono text-xs"
                  maxLength={200}
                />
                <span className="text-muted-foreground truncate text-xs" title={shown ?? ""}>
                  {shown ? `→ ${shown}` : "—"}
                </span>
              </div>
            );
          })}
        </div>
        <SubmitButton className="w-fit">Salvar mapeamento</SubmitButton>
      </ActionForm>
    </div>
  );
}
