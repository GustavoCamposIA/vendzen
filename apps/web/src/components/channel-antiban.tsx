import { WEEKDAY_SHORT, type SendWindow, type WarmupStep } from "@vendzen/core";
import { Field } from "@/components/form";

/**
 * Campos de proteção do número (Fase 3b, ADR 0014): limites por hora e por dia, janela de
 * envio, aquecimento de número novo e intervalo entre mensagens. Mensagem que estoura uma
 * regra fica "retida" com o motivo visível na conversa e sai sozinha quando libera.
 */
export function AntiBanFields({
  channel,
}: {
  channel: {
    id: string;
    hourly_limit: number | null;
    daily_limit: number | null;
    window: SendWindow | null;
    warmup_enabled: boolean;
    warmup_steps: WarmupStep[];
    min_interval_ms: number;
    jitter_ms: number;
  };
}) {
  const w = channel.window;
  const steps = [...channel.warmup_steps, ...Array.from({ length: Math.max(0, 5 - channel.warmup_steps.length) }, () => null)].slice(0, 5);
  return (
    <>
      <input type="hidden" name="id" value={channel.id} />
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">Limites de envio</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Por hora" name="hourly_limit" type="number" min={1} defaultValue={channel.hourly_limit ?? ""} placeholder="Sem limite" />
          <Field label="Por dia" name="daily_limit" type="number" min={1} defaultValue={channel.daily_limit ?? ""} placeholder="Sem limite" />
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">Horário de envio</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="window_enabled" defaultChecked={Boolean(w)} className="size-4" />
          Só enviar dentro do horário abaixo (fora dele a mensagem espera)
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Das" name="window_start" type="time" defaultValue={w?.start ?? "08:00"} />
          <Field label="Até" name="window_end" type="time" defaultValue={w?.end ?? "20:00"} />
        </div>
        <div className="flex flex-wrap gap-3" role="group" aria-label="Dias da semana">
          {WEEKDAY_SHORT.map((d, i) => (
            <label key={d} className="flex items-center gap-1 text-sm">
              <input type="checkbox" name="window_days" value={i} defaultChecked={w ? w.days.includes(i) : i >= 1 && i <= 5} className="size-4" />
              {d}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">Aquecimento de número novo</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="warmup_enabled" defaultChecked={channel.warmup_enabled} className="size-4" />
          Limitar mensagens para contatos que nunca responderam, crescendo por degraus
        </label>
        <div className="grid gap-2">
          {steps.map((s, i) => (
            <div key={i} className="grid grid-cols-2 gap-2">
              <Field
                label={`Degrau ${i + 1}: até o dia`}
                name={`warmup_until_${i}`}
                type="number"
                min={1}
                max={90}
                defaultValue={s?.until_day ?? ""}
              />
              <Field label="Máximo por dia" name={`warmup_daily_${i}`} type="number" min={1} defaultValue={s?.daily ?? ""} />
            </div>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="restart_warmup" className="size-4" />
          Recomeçar o aquecimento hoje (número trocado ou recém-banido)
        </label>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">Ritmo</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Intervalo mínimo (segundos)"
            name="min_interval_s"
            type="number"
            min={0}
            step="0.5"
            defaultValue={channel.min_interval_ms / 1000}
          />
          <Field
            label="Variação aleatória (segundos)"
            name="jitter_s"
            type="number"
            min={0}
            step="0.5"
            defaultValue={channel.jitter_ms / 1000}
            hint="Somada ao intervalo para o envio não parecer robô."
          />
        </div>
      </fieldset>
    </>
  );
}

export function describeWindow(w: SendWindow | null): string {
  if (!w) return "a qualquer hora";
  const days = w.days.length === 7 ? "todos os dias" : w.days.map((d) => WEEKDAY_SHORT[d]).join(", ");
  return `${days}, ${w.start}–${w.end}`;
}
