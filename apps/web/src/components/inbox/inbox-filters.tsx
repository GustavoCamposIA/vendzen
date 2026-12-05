"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Input } from "@/components/ui/input";
import { SELECT_CLASS } from "@/components/form";

type Option = { id: string; name: string };

/** Espera depois da última tecla antes de buscar. */
const SEARCH_DELAY_MS = 400;

/**
 * Filtros da inbox: aplicam sozinhos (seleção na hora, busca após uma pausa na digitação),
 * sem botão. A URL continua sendo a fonte da verdade (o servidor lê os filtros dela).
 */
export function InboxFilters({
  base,
  scope,
  q,
  status,
  statuses,
  sectorId,
  sectors,
  channelId,
  channels,
  unread,
  followup,
}: {
  base: string;
  scope: string;
  q: string;
  status: string;
  statuses: Record<string, string>;
  sectorId: string;
  sectors: Option[];
  channelId: string;
  channels: Option[];
  unread: boolean;
  followup: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const values = { status, sector: sectorId, channel: channelId, unread: unread ? "1" : "", followup: followup ? "1" : "", q };

  function go(patch: Partial<typeof values>) {
    const v = { ...values, ...patch };
    const params = new URLSearchParams();
    if (scope !== "all") params.set("scope", scope);
    if (v.status && v.status !== "open") params.set("status", v.status);
    if (v.q.trim()) params.set("q", v.q.trim());
    if (v.unread) params.set("unread", "1");
    if (v.followup) params.set("followup", "1");
    if (v.channel) params.set("channel", v.channel);
    if (v.sector) params.set("sector", v.sector);
    const qs = params.toString();
    startTransition(() => router.replace(qs ? `${base}?${qs}` : base, { scroll: false }));
  }

  // Busca: aplica depois de uma pausa (sem disparar na primeira renderização).
  useEffect(() => {
    if (text === q) return;
    timer.current = setTimeout(() => go({ q: text }), SEARCH_DELAY_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só a digitação dispara; `go` usa os filtros desta renderização
  }, [text]);

  return (
    <form
      role="search"
      aria-busy={pending}
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (timer.current) clearTimeout(timer.current);
        go({ q: text });
      }}
    >
      <Input
        name="q"
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Buscar nome ou telefone"
        aria-label="Buscar conversa"
      />
      <div className="grid grid-cols-2 gap-2">
        <select
          name="status"
          value={status}
          onChange={(e) => go({ status: e.target.value })}
          aria-label="Situação"
          className={SELECT_CLASS}
        >
          {Object.entries(statuses).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {sectors.length ? (
          <select
            name="sector"
            value={sectorId}
            onChange={(e) => go({ sector: e.target.value })}
            aria-label="Setor"
            className={SELECT_CLASS}
          >
            <option value="">Todos os setores</option>
            {sectors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : null}
        {channels.length > 1 ? (
          <select
            name="channel"
            value={channelId}
            onChange={(e) => go({ channel: e.target.value })}
            aria-label="Conexão"
            className={SELECT_CLASS}
          >
            <option value="">Todos os números</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="unread"
          checked={unread}
          onChange={(e) => go({ unread: e.target.checked ? "1" : "" })}
          className="size-4"
        />
        Só não lidas
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="followup"
          checked={followup}
          onChange={(e) => go({ followup: e.target.checked ? "1" : "" })}
          className="size-4"
        />
        Em follow-up
      </label>
      </div>
    </form>
  );
}
