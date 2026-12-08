"use client";

import { useState } from "react";

type Point = { day: string; messages: number };

const DAY = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", timeZone: "UTC" });
const NUM = new Intl.NumberFormat("pt-BR");
const label = (day: string) => DAY.format(new Date(`${day}T00:00:00Z`)).replace(".", "");

/** Teto "redondo" do eixo (1, 2, 5 × 10ⁿ) para a linha de referência não cair num número quebrado. */
function niceMax(n: number) {
  if (n <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(n));
  return ([1, 2, 5, 10].find((m) => m * p >= n) ?? 10) * p;
}

/**
 * Mensagens por dia (30 dias), uma série só: barras finas na cor da marca, ponta arredondada,
 * 2px entre elas, grade discreta e o valor do dia ao passar o mouse ou focar. A tabela vai junto
 * para leitor de tela.
 */
export function ActivityChart({ data }: { data: Point[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...data.map((d) => d.messages)));
  const current = hover === null ? null : data[hover];
  const ticks = [0, Math.floor((data.length - 1) / 2), data.length - 1];

  return (
    <figure className="grid gap-2">
      <div className="text-muted-foreground flex h-5 items-center justify-between text-xs" aria-live="polite">
        <span>{current ? `${label(current.day)}: ${NUM.format(current.messages)} mensagens` : "Passe o mouse nas barras para ver o dia."}</span>
        <span className="tabular-nums">máx. da escala {NUM.format(max)}</span>
      </div>
      <div className="relative h-44" onMouseLeave={() => setHover(null)}>
        {/* Grade: base e metade da escala. */}
        <div aria-hidden className="border-border/70 absolute inset-x-0 top-0 border-t border-dashed" />
        <div aria-hidden className="border-border/70 absolute inset-x-0 top-1/2 border-t border-dashed" />
        <div aria-hidden className="bg-border absolute inset-x-0 bottom-0 h-px" />
        <div aria-hidden className="absolute inset-0 flex items-end gap-[2px]">
          {data.map((d, i) => (
            <div
              key={d.day}
              className="group relative flex h-full flex-1 items-end"
              onMouseEnter={() => setHover(i)}
            >
              <div
                className={`w-full rounded-t-[4px] transition-colors ${hover === i ? "bg-chart-2" : "bg-primary/85"}`}
                style={{ height: d.messages > 0 ? `max(${(d.messages / max) * 100}%, 3px)` : "0px" }}
              />
            </div>
          ))}
        </div>
      </div>
      <div aria-hidden className="text-muted-foreground flex justify-between text-[11px]">
        {ticks.map((i) => (
          <span key={i}>{data[i] ? label(data[i].day) : ""}</span>
        ))}
      </div>
      <figcaption className="sr-only">Mensagens enviadas e recebidas por dia nos últimos 30 dias, em todas as empresas.</figcaption>
      <table className="sr-only">
        <thead>
          <tr>
            <th scope="col">Dia</th>
            <th scope="col">Mensagens</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.day}>
              <td>{label(d.day)}</td>
              <td>{d.messages}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
