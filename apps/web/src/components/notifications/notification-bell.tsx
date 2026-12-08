"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BellIcon, CheckCheckIcon } from "lucide-react";
import { unreadBadge, type NotificationKind } from "@vendzen/core";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useRealtime } from "@/components/realtime";
import { formatWaiting } from "@/lib/datetime";
import { NotificationKindIcon } from "./notification-icon";

/**
 * Sino de avisos (Fase 10a, ADR 0035): o número de não lidos e os 20 mais novos. Atualiza pelo
 * sinal `notification` (só chega ao destinatário). Aviso novo toca um som curto e, com a aba
 * em segundo plano, mostra o aviso do navegador, conforme as preferências da pessoa.
 */

type Item = { id: string; kind: NotificationKind; title: string; body: string; href: string | null; read_at: string | null; created_at: string };

export function ago(iso: string, now = new Date()): string {
  const w = formatWaiting(iso, now);
  return !w || w === "agora" ? "agora" : `há ${w}`;
}

/** Dois toques curtos gerados no navegador (sem arquivo de áudio). */
function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ac = new Ctx();
    [880, 1320].forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.frequency.value = freq;
      osc.type = "sine";
      const t = ac.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.15, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(gain).connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.2);
    });
    setTimeout(() => void ac.close(), 800);
  } catch {
    // navegador sem áudio: segue sem som
  }
}

async function fetchList(): Promise<{ items: Item[]; unread: number } | null> {
  const res = await fetch("/api/v1/notifications?limit=20", { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  const json = (await res.json()) as { data: Item[]; meta: { unread: number } };
  return { items: json.data, unread: json.meta.unread };
}

async function markRead(body: { ids: string[] } | { all: true }) {
  await fetch("/api/v1/notifications/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

export function NotificationBell({ initialUnread, sound, browser }: { initialUnread: number; sound: boolean; browser: boolean }) {
  const router = useRouter();
  const [unread, setUnread] = useState(initialUnread);
  const [items, setItems] = useState<Item[] | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const apply = useCallback(
    (r: { items: Item[]; unread: number }) => {
      setItems(r.items);
      setUnread(r.unread);
      const known = seen.current;
      const fresh = known ? r.items.filter((i) => !i.read_at && !known.has(i.id)) : [];
      seen.current = new Set(r.items.map((i) => i.id));
      if (!fresh.length) return;
      if (sound) chime();
      if (browser && typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
        const first = fresh[0]!;
        const n = new Notification(fresh.length > 1 ? `${fresh.length} avisos novos no Vendzen` : first.title, {
          body: fresh.length > 1 ? first.title : first.body,
          tag: "vendzen-aviso",
        });
        n.onclick = () => {
          window.focus();
          if (first.href) router.push(first.href);
          n.close();
        };
      }
    },
    [sound, browser, router],
  );

  // Só vale a resposta do pedido mais novo: uma lenta que chega depois não desfaz o número certo.
  const lastRequest = useRef(0);
  const load = useCallback(
    (isAlive: () => boolean = () => true) => {
      const n = ++lastRequest.current;
      void fetchList().then((r) => r && isAlive() && n === lastRequest.current && apply(r));
    },
    [apply],
  );
  const refresh = useCallback(() => load(), [load]);

  // Carrega uma vez para saber o que já existia (o que chegar depois toca o som).
  useEffect(() => {
    let alive = true;
    load(() => alive);
    return () => {
      alive = false;
    };
  }, [load]);

  useRealtime(["notification"], refresh);

  const open = async (item: Item) => {
    if (!item.read_at) {
      setItems((prev) => prev?.map((i) => (i.id === item.id ? { ...i, read_at: new Date().toISOString() } : i)) ?? null);
      setUnread((n) => Math.max(0, n - 1));
      await markRead({ ids: [item.id] });
    }
  };

  const readAll = async () => {
    setItems((prev) => prev?.map((i) => ({ ...i, read_at: i.read_at ?? new Date().toISOString() })) ?? null);
    setUnread(0);
    await markRead({ all: true });
  };

  const badge = unreadBadge(unread);
  return (
    // Não modal: o resto da tela continua acessível (sem aria-hidden por fora) com o sino aberto.
    <DropdownMenu modal={false} onOpenChange={(o) => o && refresh()}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={badge ? `Avisos: ${unread} ${unread === 1 ? "não lido" : "não lidos"}` : "Avisos"}>
          <BellIcon aria-hidden />
          {badge && (
            <span aria-hidden className="bg-primary text-primary-foreground absolute -top-0.5 -right-0.5 min-w-4 rounded-full px-1 text-center text-[10px] leading-4 font-semibold">
              {badge}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-96 max-w-[calc(100vw-2rem)] p-0">
        <div className="flex items-center justify-between px-3 py-2">
          <DropdownMenuLabel className="p-0 text-sm">Avisos</DropdownMenuLabel>
          {unread > 0 && (
            <DropdownMenuItem
              className="h-7 px-2 text-xs"
              onSelect={(e) => {
                e.preventDefault();
                void readAll();
              }}
            >
              <CheckCheckIcon aria-hidden /> Marcar todos como lidos
            </DropdownMenuItem>
          )}
        </div>
        <DropdownMenuSeparator className="my-0" />
        <div className="max-h-[60vh] overflow-y-auto">
          {items === null ? (
            <p className="text-muted-foreground px-3 py-6 text-center text-sm">Carregando…</p>
          ) : items.length === 0 ? (
            <p className="text-muted-foreground px-3 py-6 text-center text-sm">Nenhum aviso por aqui.</p>
          ) : (
            items.map((item) => {
              const content = (
                <div className="flex w-full gap-2">
                  <NotificationKindIcon kind={item.kind} className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className={item.read_at ? "text-muted-foreground text-sm" : "text-sm font-medium"}>{item.title}</p>
                    {item.body && <p className="text-muted-foreground line-clamp-2 text-xs">{item.body}</p>}
                    <p className="text-muted-foreground text-[11px]">{ago(item.created_at)}</p>
                  </div>
                  {!item.read_at && <span className="bg-primary mt-1.5 size-2 shrink-0 rounded-full" aria-label="não lido" />}
                </div>
              );
              return (
                <DropdownMenuItem key={item.id} asChild={!!item.href} className="cursor-pointer rounded-none px-3 py-2" onSelect={() => void open(item)}>
                  {item.href ? <Link href={item.href}>{content}</Link> : content}
                </DropdownMenuItem>
              );
            })
          )}
        </div>
        <DropdownMenuSeparator className="my-0" />
        <DropdownMenuItem asChild className="justify-center rounded-none py-2 text-sm">
          <Link href="/avisos">Ver todos os avisos</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
