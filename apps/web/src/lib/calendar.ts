/**
 * Contas do calendário da Agenda (visões de semana e de mês). Puras: datas como chave local
 * "AAAA-MM-DD" (sem fuso) e minutos desde a meia-noite local; quem chama converte com o fuso
 * da organização.
 */

const DAY_MS = 86_400_000;

function parts(key: string): [number, number, number] {
  return key.split("-").map(Number) as [number, number, number];
}

export function isDateKey(v: string | undefined | null): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = parts(key);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Segunda-feira da semana que contém `key`. */
export function mondayOf(key: string): string {
  const [y, m, d] = parts(key);
  const back = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(key, -back);
}

/** Mesmo dia (ou o último que existir) `n` meses depois. */
export function addMonths(key: string, n: number): string {
  const [y, m, d] = parts(key);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/** "AAAA-MM" do dia. */
export function monthOf(key: string): string {
  return key.slice(0, 7);
}

/** Semanas (segunda a domingo) que cobrem o mês de `key`: 4 a 6 linhas de 7 dias. */
export function monthWeeks(key: string): string[][] {
  const [y, m] = parts(key);
  const first = `${monthOf(key)}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${monthOf(key)}-${String(lastDay).padStart(2, "0")}`;
  const weeks: string[][] = [];
  for (let start = mondayOf(first); start <= last; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  return weeks;
}

/** Minutos desde a meia-noite no fuso `tz`. */
export function minutesInZone(date: Date, tz: string): number {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}

/**
 * Horas mostradas na grade da semana: das 8 às 18 por padrão, abrindo para caber as reuniões.
 * Devolve [primeira hora, hora final exclusiva].
 */
export function hourRange(events: ReadonlyArray<{ start: number; end: number }>, base: [number, number] = [8, 18]): [number, number] {
  let [from, to] = base;
  for (const e of events) {
    from = Math.min(from, Math.floor(e.start / 60));
    to = Math.max(to, Math.ceil(Math.max(e.end, e.start + 15) / 60));
  }
  return [Math.max(0, from), Math.min(24, to)];
}

export type Placed = { lane: number; lanes: number };

/**
 * Colunas das reuniões que se cruzam no mesmo dia (agenda da equipe): cada grupo de reuniões
 * encadeadas divide a largura em `lanes`, e cada uma fica na primeira coluna livre.
 */
export function layoutDay(events: ReadonlyArray<{ id: string; start: number; end: number }>): Map<string, Placed> {
  const sorted = [...events].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = new Map<string, Placed>();
  let cluster: Array<{ id: string; lane: number }> = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const c of cluster) out.set(c.id, { lane: c.lane, lanes: laneEnds.length });
    cluster = [];
    laneEnds = [];
  };
  for (const e of sorted) {
    const end = Math.max(e.end, e.start + 15);
    if (e.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= e.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else laneEnds[lane] = end;
    cluster.push({ id: e.id, lane });
    clusterEnd = Math.max(clusterEnd, end);
  }
  flush();
  return out;
}
