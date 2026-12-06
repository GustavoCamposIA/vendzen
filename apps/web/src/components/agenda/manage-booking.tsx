"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatWhen, SlotPicker, useBrowserTimeZone } from "./slot-picker";

type ApiResult<T> = { ok: true; data: T } | { ok: false; error: { message: string } };

/**
 * Link do e-mail (Fase 8a): remarcar escolhendo outro horário ou cancelar, sem login. Tipo sem
 * página pública (Fase 8d, `rescheduleByChat`): só cancela; outro horário é pelo WhatsApp.
 */
export function ManageBooking({
  id,
  token,
  start,
  reschedulable,
  rescheduleByChat = false,
}: {
  id: string;
  token: string;
  start: string;
  reschedulable: boolean;
  rescheduleByChat?: boolean;
}) {
  const api = `/api/reuniao/${encodeURIComponent(id)}`;
  const tz = useBrowserTimeZone();
  const [mode, setMode] = useState<"menu" | "remarcar" | "cancelar">("menu");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  async function loadSlots() {
    setError(null);
    setSlots(null);
    try {
      const r = (await (await fetch(`${api}?t=${encodeURIComponent(token)}`, { cache: "no-store" })).json()) as ApiResult<{ slots: string[] }>;
      if (r.ok) setSlots(r.data.slots);
      else setError(r.error.message);
    } catch {
      setError("Não foi possível carregar os horários. Tente de novo.");
    }
  }

  async function send(body: Record<string, unknown>, success: string) {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: token, ...body }) });
      const r = (await res.json()) as ApiResult<unknown>;
      if (r.ok) setDone(success);
      else {
        setError(r.error.message);
        if (res.status === 409 && body.action === "remarcar") {
          setSelected(null);
          void loadSlots();
        }
      }
    } catch {
      setError("Não foi possível concluir agora. Tente de novo.");
    } finally {
      setSending(false);
    }
  }

  if (done) {
    return (
      <p role="status" className="font-medium">
        {done}
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      <p className="text-sm">
        <span className="text-muted-foreground">No seu fuso: </span>
        {formatWhen(start, tz)}
      </p>
      {rescheduleByChat && mode === "menu" ? <p className="text-sm">Precisa de outro horário? É só responder na nossa conversa do WhatsApp.</p> : null}
      {mode === "menu" ? (
        <div className="flex flex-wrap gap-2">
          {reschedulable ? (
            <Button
              type="button"
              onClick={() => {
                setMode("remarcar");
                void loadSlots();
              }}
            >
              Escolher outro horário
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => setMode("cancelar")}>
            Cancelar reunião
          </Button>
        </div>
      ) : null}

      {mode === "remarcar" ? (
        <div className="grid gap-4 border-t pt-4">
          {slots === null && !error ? <p className="text-muted-foreground text-sm">Carregando horários…</p> : null}
          {slots ? <SlotPicker slots={slots} timeZone={tz} selected={selected} onSelect={setSelected} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!selected || sending}
              onClick={() => selected && void send({ action: "remarcar", start: selected }, `Pronto! Reunião remarcada para ${formatWhen(selected, tz)}. O novo convite vai por e-mail.`)}
            >
              {sending ? "Remarcando…" : "Confirmar novo horário"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode("menu")}>
              Voltar
            </Button>
          </div>
        </div>
      ) : null}

      {mode === "cancelar" ? (
        <div className="grid gap-3 border-t pt-4">
          <div className="grid gap-1.5">
            <Label htmlFor="m-reason">Quer contar o motivo? (opcional)</Label>
            <Textarea id="m-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="destructive" disabled={sending} onClick={() => void send({ action: "cancelar", reason }, "Reunião cancelada. Se quiser, é só marcar outro horário.")}>
              {sending ? "Cancelando…" : "Cancelar reunião"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode("menu")}>
              Voltar
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
