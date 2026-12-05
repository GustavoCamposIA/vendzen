/**
 * Atualizações pela tela (Fase 9, ADR 0034). O vigia da VPS grava o estado e o andamento; estas
 * regras puras decidem o que a tela mostra e o que os botões podem fazer. O app só registra
 * pedidos (o tipo, sem parâmetro): quem roda o update.sh é o vigia, fora dos contêineres.
 */

/** Sem sinal do vigia há mais que isto = parado (ele roda a cada minuto). */
export const VIGIA_STALE_MS = 3 * 60_000;
/** Pedido que o vigia não pegou nesse tempo expira (não roda depois de surpresa). */
export const UPDATE_REQUEST_TTL_MINUTES = 15;

export const UPDATE_KINDS = ["verificar", "atualizar"] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];

export const UPDATE_STEPS = ["backup", "codigo", "imagens", "app", "pronto"] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];
export const UPDATE_STEP_LABELS: Record<UpdateStep, string> = {
  backup: "Backup do banco e dos arquivos",
  codigo: "Código novo",
  imagens: "Imagens da versão (baixando ou compilando)",
  app: "Banco e app (o sistema reinicia)",
  pronto: "Pronto",
};

export const UPDATE_REQUEST_STATUSES = ["pendente", "rodando", "ok", "voltou", "falhou", "expirado"] as const;
export type UpdateRequestStatus = (typeof UPDATE_REQUEST_STATUSES)[number];
export const UPDATE_REQUEST_STATUS_LABELS: Record<UpdateRequestStatus, string> = {
  pendente: "Na fila do vigia",
  rodando: "Rodando",
  ok: "Concluída",
  voltou: "Voltou para a versão anterior",
  falhou: "Falhou",
  expirado: "Expirou (o vigia não pegou a tempo)",
};
export const isOpenUpdateStatus = (s: string) => s === "pendente" || s === "rodando";

export type UpdateChange = { sha: string; title: string; date: string | null };

/** Lista do que mudou (jsonb gravado pelo vigia) → tipo, tolerante a lixo. */
export function readUpdateChanges(raw: unknown): UpdateChange[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === "object")
    .map((c) => ({ sha: String(c.sha ?? ""), title: String(c.title ?? "").trim(), date: typeof c.date === "string" ? c.date : null }))
    .filter((c) => /^[0-9a-f]{7,40}$/.test(c.sha) && c.title !== "");
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "—");

export type UpdateStateInput = {
  current_sha: string | null;
  latest_sha: string | null;
  checked_at: Date | string | null;
  vigia_seen_at: Date | string | null;
};

export type UpdateStatus = {
  /** `nunca`: o vigia nunca deu sinal (instalação antiga ou computador de desenvolvimento). */
  vigia: "ok" | "sem_sinal" | "nunca";
  vigiaSilentMinutes: number | null;
  hasUpdate: boolean;
  canCheck: boolean;
  canUpdate: boolean;
  /** Por que o botão Atualizar está desligado (texto para a tela), ou null. */
  updateBlocked: string | null;
  checkBlocked: string | null;
};

/** O que a tela pode fazer agora, a partir do estado do vigia e do pedido aberto (se houver). */
export function updateStatus(
  state: UpdateStateInput,
  open: { kind: UpdateKind; status: string } | null,
  now: Date = new Date(),
): UpdateStatus {
  const seen = state.vigia_seen_at ? new Date(state.vigia_seen_at).getTime() : null;
  const vigia: UpdateStatus["vigia"] = seen === null ? "nunca" : now.getTime() - seen > VIGIA_STALE_MS ? "sem_sinal" : "ok";
  const vigiaSilentMinutes = seen === null ? null : Math.max(0, Math.floor((now.getTime() - seen) / 60_000));
  const hasUpdate = Boolean(state.current_sha && state.latest_sha && state.current_sha !== state.latest_sha);
  const busy = open && isOpenUpdateStatus(open.status) ? (open.kind === "atualizar" ? "Já tem uma atualização em andamento." : "Aguarde a verificação em andamento.") : null;
  const vigiaDown =
    vigia === "nunca"
      ? "O vigia ainda não está instalado nesta VPS."
      : vigia === "sem_sinal"
        ? `Sem sinal do vigia há ${vigiaSilentMinutes} min.`
        : null;
  // Rodando: o vigia está ocupado (o sinal pode atrasar numa compilação longa).
  const first = open?.status === "rodando" ? (busy ?? vigiaDown) : (vigiaDown ?? busy);
  const checkBlocked = first;
  const updateBlocked = first ?? (hasUpdate ? null : "Já está na versão mais nova.");
  return { vigia, vigiaSilentMinutes, hasUpdate, canCheck: checkBlocked === null, canUpdate: updateBlocked === null, updateBlocked, checkBlocked };
}

/** Índice da etapa (para a barra de andamento); `pronto` = todas feitas. */
export function updateStepIndex(step: string | null | undefined): number {
  const i = UPDATE_STEPS.indexOf((step ?? "") as UpdateStep);
  return i < 0 ? -1 : i;
}
