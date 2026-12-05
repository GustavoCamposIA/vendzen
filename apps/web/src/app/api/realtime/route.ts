import { requireOrg } from "@/server/session";
import { subscribe, type RealtimeSignal } from "@/server/realtime";

/**
 * Server-Sent Events com os sinais da organização ativa (ADR 0011). Exige sessão como
 * qualquer tela. Só ids: o cliente recarrega o que precisa pelas rotas normais.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 25_000;

export async function GET(req: Request) {
  const { ctx } = await requireOrg("inbox.read");
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = await subscribe(ctx.orgId, (s: RealtimeSignal) => {
        // Aviso é de uma pessoa só (ADR 0035): os das outras nem saem daqui.
        if (s.kind === "notification" && s.user !== ctx.userId) return;
        send(`event: signal\ndata: ${JSON.stringify(s)}\n\n`);
      });
      const heartbeat = setInterval(() => send(`: ping\n\n`), HEARTBEAT_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // já fechado
        }
      };
      req.signal.addEventListener("abort", cleanup);
      // Reconexão do navegador em 3 s; o "ready" faz a tela recarregar o que pode ter perdido.
      send(`retry: 3000\nevent: ready\ndata: {}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
