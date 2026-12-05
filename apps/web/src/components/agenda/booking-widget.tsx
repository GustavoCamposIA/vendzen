"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatWhen, googleTemplateUrl, SlotPicker, useBrowserTimeZone } from "./slot-picker";

type Question = { key: string; label: string; kind: "texto" | "paragrafo"; required: boolean };
type Confirmation = { id: string; start: string; end: string; manageUrl: string; title: string; hostName: string };
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: { message: string } };

async function fetchSlots(api: string): Promise<{ slots: string[] } | { error: string }> {
  try {
    const r = (await (await fetch(api, { cache: "no-store" })).json()) as ApiResult<{ slots: string[] }>;
    return r.ok ? { slots: r.data.slots } : { error: r.error.message };
  } catch {
    return { error: "Não foi possível carregar os horários. Confira a internet e tente de novo." };
  }
}

/** Página pública (Fase 8a): dia → horário → formulário → confirmação. */
export function BookingWidget({ orgSlug, typeSlug, title, questions }: { orgSlug: string; typeSlug: string; title: string; questions: Question[] }) {
  const api = `/api/agendar/${encodeURIComponent(orgSlug)}/${encodeURIComponent(typeSlug)}`;
  const tz = useBrowserTimeZone();
  const [slots, setSlots] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<Confirmation | null>(null);
  const startedAt = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);

  function apply(r: { slots: string[] } | { error: string }) {
    if ("slots" in r) setSlots(r.slots);
    else setLoadError(r.error);
  }

  function load() {
    void fetchSlots(api).then(apply);
  }

  useEffect(() => {
    startedAt.current = Date.now();
    let alive = true;
    void fetchSlots(api).then((r) => {
      if (alive) apply(r);
    });
    return () => {
      alive = false;
    };
  }, [api]);

  useEffect(() => {
    if (selected) formRef.current?.querySelector<HTMLInputElement>("input[name=name]")?.focus();
  }, [selected]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const f = new FormData(e.currentTarget);
    const answers: Record<string, string> = {};
    for (const q of questions) answers[q.key] = String(f.get(`q_${q.key}`) ?? "");
    setSending(true);
    setError(null);
    try {
      const res = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          start: selected,
          timezone: tz,
          name: f.get("name"),
          email: f.get("email"),
          phone: f.get("phone"),
          answers,
          _hp: f.get("website"),
          _t: startedAt.current,
        }),
      });
      const r = (await res.json()) as ApiResult<Confirmation>;
      if (r.ok) setDone(r.data);
      else {
        setError(r.error.message);
        if (res.status === 409) {
          setSelected(null);
          load();
        }
      }
    } catch {
      setError("Não foi possível agendar agora. Tente de novo.");
    } finally {
      setSending(false);
    }
  }

  if (done) {
    return (
      <div className="grid gap-3" role="status">
        <h2 className="text-lg font-semibold">Reunião confirmada</h2>
        <p>
          {done.title} com {done.hostName}, <span className="font-medium">{formatWhen(done.start, tz)}</span>.
        </p>
        <p className="text-muted-foreground text-sm">Mandamos a confirmação para o seu e-mail, com o convite para a sua agenda e o link da reunião.</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={googleTemplateUrl(done.title, done.start, done.end, `Remarcar ou cancelar: ${done.manageUrl}`)} target="_blank" rel="noreferrer">
              Pôr no Google Agenda
            </a>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <a href={done.manageUrl}>Remarcar ou cancelar</a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      {loadError ? (
        <div className="grid gap-2" role="alert">
          <p className="text-destructive text-sm">{loadError}</p>
          <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => {
              setLoadError(null);
              load();
            }}>
            Tentar de novo
          </Button>
        </div>
      ) : slots === null ? (
        <p className="text-muted-foreground text-sm" aria-live="polite">
          Carregando horários…
        </p>
      ) : (
        <SlotPicker slots={slots} timeZone={tz} selected={selected} onSelect={setSelected} />
      )}

      {selected ? (
        <form ref={formRef} onSubmit={submit} className="grid gap-4 border-t pt-5" noValidate>
          <p className="text-sm">
            <span className="text-muted-foreground">Horário escolhido: </span>
            <span className="font-medium">{formatWhen(selected, tz)}</span>
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="b-name">Seu nome</Label>
            <Input id="b-name" name="name" required minLength={2} maxLength={120} autoComplete="name" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="b-email">E-mail</Label>
              <Input id="b-email" name="email" type="email" required maxLength={254} autoComplete="email" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="b-phone">WhatsApp</Label>
              <Input id="b-phone" name="phone" type="tel" maxLength={32} autoComplete="tel" placeholder="(11) 98888-7777" />
            </div>
          </div>
          {questions.map((q) => (
            <div key={q.key} className="grid gap-1.5">
              <Label htmlFor={`b-q-${q.key}`}>
                {q.label}
                {q.required ? <span aria-hidden> *</span> : null}
              </Label>
              {q.kind === "paragrafo" ? (
                <Textarea id={`b-q-${q.key}`} name={`q_${q.key}`} required={q.required} maxLength={2000} rows={3} />
              ) : (
                <Input id={`b-q-${q.key}`} name={`q_${q.key}`} required={q.required} maxLength={2000} />
              )}
            </div>
          ))}
          {/* Campo isca: pessoas não veem; robôs preenchem. */}
          <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label htmlFor="b-website">Não preencha</label>
            <input id="b-website" name="website" tabIndex={-1} autoComplete="off" />
          </div>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" disabled={sending}>
              {sending ? "Agendando…" : "Confirmar reunião"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setSelected(null)}>
              Trocar horário
            </Button>
          </div>
        </form>
      ) : null}
      <span className="sr-only">{title}</span>
    </div>
  );
}
