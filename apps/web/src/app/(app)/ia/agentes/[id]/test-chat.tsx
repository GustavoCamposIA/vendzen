"use client";

import { useRef, useState, useTransition } from "react";
import { BotIcon, RotateCcwIcon, SendIcon, UserIcon, WrenchIcon } from "lucide-react";
import { formatUsdMicros } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { testAgentAction } from "../../actions";

type Turn =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      blocked: string | null;
      handoff: string | null;
      transfer: string | null;
      tools: { label: string; input: unknown; ok: boolean; note: string }[];
      cost: number;
    };

/**
 * Conversa simulada com uma versão do agente. As ferramentas não gravam nada, mas a
 * chamada ao modelo é real (usa a chave da empresa) e conta no orçamento como teste.
 */
export function TestChat({ agentId, versions }: { agentId: string; versions: { id: string; label: string }[] }) {
  const [versionId, setVersionId] = useState(versions[0]?.id ?? "");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const total = turns.reduce((s, t) => s + (t.role === "assistant" ? t.cost : 0), 0);

  function send() {
    const message = text.trim();
    if (!message || pending) return;
    const history = turns.map((t) => ({ role: t.role, text: t.role === "assistant" && t.blocked ? "" : t.text }));
    setTurns((prev) => [...prev, { role: "user", text: message }]);
    setText("");
    setError(null);
    start(async () => {
      const r = await testAgentAction({ agentId, versionId: versionId || null, message, history });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setTurns((prev) => [
        ...prev,
        { role: "assistant", text: r.result.reply, blocked: r.result.blocked, handoff: r.result.handoff, transfer: r.result.transfer, tools: r.result.tools, cost: r.result.costMicros },
      ]);
      inputRef.current?.focus();
    });
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor="test-version" className="font-medium">
          Versão
        </label>
        <select
          id="test-version"
          value={versionId}
          onChange={(e) => setVersionId(e.target.value)}
          className="border-input bg-card shadow-field h-8 rounded-lg border px-2.5 text-sm"
        >
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground text-xs">Custo desta conversa de teste: {formatUsdMicros(total)}</span>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setTurns([])} disabled={pending || turns.length === 0}>
          <RotateCcwIcon /> Recomeçar
        </Button>
      </div>

      <div className="bg-muted/40 grid max-h-[28rem] min-h-48 gap-3 overflow-y-auto rounded-lg border p-3" aria-live="polite">
        {turns.length === 0 ? (
          <p className="text-muted-foreground m-auto max-w-sm text-center text-sm">
            Escreva como se fosse o cliente no WhatsApp. Nada é gravado no CRM; a chamada ao modelo é real e conta no orçamento.
          </p>
        ) : null}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="flex justify-end gap-2">
              <p className="bg-bubble-out max-w-[80%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap">{t.text}</p>
              <UserIcon className="text-muted-foreground mt-1 size-4 shrink-0" aria-label="Cliente" />
            </div>
          ) : (
            <div key={i} className="flex gap-2">
              <BotIcon className="text-primary mt-1 size-4 shrink-0" aria-label="Agente" />
              <div className="grid max-w-[80%] gap-1">
                {t.tools.map((tool, j) => (
                  <p key={j} className={`flex items-start gap-1 text-xs ${tool.ok ? "text-muted-foreground" : "text-destructive"}`}>
                    <WrenchIcon className="mt-0.5 size-3 shrink-0" />
                    <span>
                      {tool.label}: <code className="break-all">{JSON.stringify(tool.input)}</code> — {tool.note}
                    </span>
                  </p>
                ))}
                {t.text ? (
                  <p className={`bg-background rounded-lg border px-3 py-2 text-sm whitespace-pre-wrap ${t.blocked ? "line-through opacity-60" : ""}`}>{t.text}</p>
                ) : null}
                {t.blocked ? <p className="text-destructive text-xs">Não seria enviada: {t.blocked}</p> : null}
                {t.handoff ? <p className="text-xs font-medium">→ Passaria para a equipe: {t.handoff}</p> : null}
                {t.transfer ? (
                  <p className="text-xs font-medium">→ Passaria para {t.transfer}, que continuaria a conversa (teste o colega na ficha dele).</p>
                ) : null}
                <p className="text-muted-foreground text-[11px]">{formatUsdMicros(t.cost)}</p>
              </div>
            </div>
          ),
        )}
        {pending ? <p className="text-muted-foreground text-sm">O agente está pensando…</p> : null}
      </div>

      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor="test-message" className="sr-only">
          Mensagem do cliente
        </label>
        <Textarea
          id="test-message"
          ref={inputRef}
          rows={2}
          value={text}
          maxLength={4000}
          placeholder="Escreva como um cliente escreveria"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <Button type="submit" disabled={pending || !text.trim()}>
          <SendIcon /> Enviar
        </Button>
      </form>
    </div>
  );
}
