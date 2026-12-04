"use client";

import { useEffect, useMemo, useRef } from "react";
import { officeLook, type OfficeState } from "@vendzen/core";
import { drawRoom, readTheme, ROOM_H, ROOM_W } from "./sprites";

const FRAME_MS = 160;

/**
 * A sala de um agente em pixel art. É decoração (aria-hidden): o estado em texto fica no botão
 * que a envolve. Anima a ~6 quadros por segundo e fica parada para quem pede menos movimento.
 */
export function OfficeRoom({ state, agentId }: { state: OfficeState; agentId: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const look = useMemo(() => officeLook(agentId), [agentId]);

  useEffect(() => {
    const canvas = ref.current;
    const c = canvas?.getContext("2d");
    if (!canvas || !c) return;
    const theme = readTheme(canvas);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let last = 0;
    let raf = 0;
    drawRoom(c, state, look, theme, 0);
    if (still) return;
    // O navegador já para o requestAnimationFrame com a aba escondida.
    const tick = (t: number) => {
      if (t - last >= FRAME_MS) {
        last = t;
        frame += 1;
        drawRoom(c, state, look, theme, frame);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state, look]);

  return (
    <canvas
      ref={ref}
      width={ROOM_W}
      height={ROOM_H}
      aria-hidden
      className="block aspect-[4/3] w-full rounded-md [image-rendering:pixelated]"
    />
  );
}
