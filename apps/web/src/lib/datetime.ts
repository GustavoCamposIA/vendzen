/**
 * Datas: o banco guarda UTC; a tela usa o fuso da organização (CLAUDE.md).
 * Funções puras (servidor e navegador).
 */

function offsetMs(ts: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/** "2026-12-02T18:00" (hora local da organização) → ISO UTC. null se inválido/vazio. */
export function zonedLocalToIso(local: string | null | undefined, timeZone: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local ?? "");
  if (!m) return null;
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  const first = offsetMs(guess, timeZone);
  let ts = guess - first;
  const second = offsetMs(ts, timeZone);
  if (second !== first) ts = guess - second;
  return new Date(ts).toISOString();
}

/** ISO/Date → "2026-12-02T18:00" no fuso (valor de <input type="datetime-local">). */
export function isoToZonedLocal(value: Date | string | null | undefined, timeZone: string): string {
  if (!value) return "";
  const d = new Date(value);
  const local = new Date(d.getTime() + offsetMs(d.getTime(), timeZone));
  return local.toISOString().slice(0, 16);
}

export function formatDateTime(value: Date | string | null | undefined, timeZone: string): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

/** Data sem hora (YYYY-MM-DD) → "31/12/2026". */
export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return "";
  const [y, m, d] = value.split("-");
  return `${d}/${m}/${y}`;
}

/** Início do dia seguinte no fuso, para comparar vencimentos ("vence hoje", "atrasada"). */
export function dueState(due: Date | string | null | undefined, timeZone: string, now = new Date()): "overdue" | "today" | "future" | "none" {
  if (!due) return "none";
  const d = new Date(due);
  if (d.getTime() < now.getTime()) return "overdue";
  const today = isoToZonedLocal(now, timeZone).slice(0, 10);
  return isoToZonedLocal(d, timeZone).slice(0, 10) === today ? "today" : "future";
}

export function formatRelativeDays(value: Date | string, now = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(value).getTime()) / 86_400_000);
  if (days <= 0) return "hoje";
  if (days === 1) return "há 1 dia";
  return `há ${days} dias`;
}

/** Hora curta de chat: "14:05" se for hoje (no fuso), senão "02/12". */
export function formatChatTime(value: Date | string | null | undefined, timeZone: string, now = new Date()): string {
  if (!value) return "";
  const d = new Date(value);
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  if (day(d) === day(now)) return new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" }).format(d);
  return new Intl.DateTimeFormat("pt-BR", { timeZone, day: "2-digit", month: "2-digit" }).format(d);
}

/** Há quanto tempo o cliente espera resposta: "agora", "12 min", "2 h", "3 d". */
export function formatWaiting(since: Date | string | null | undefined, now = new Date()): string | null {
  if (!since) return null;
  const min = Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 60_000));
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** Minutos de espera (para destacar SLA estourado). */
export function waitingMinutes(since: Date | string | null | undefined, now = new Date()): number {
  if (!since) return 0;
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 60_000));
}

export function isFuture(value: Date | string | null | undefined, now = new Date()): boolean {
  return Boolean(value) && new Date(value!).getTime() > now.getTime();
}
