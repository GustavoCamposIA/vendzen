/**
 * Backups pela tela (Fase 9b, ADR 0041). O vigia da VPS mede o disco e a pasta de backups e grava a
 * lista; estas regras puras decidem o que a tela mostra e o que pode ser apagado ou guardado. O app
 * só registra pedidos (o tipo e o caminho do backup): quem apaga ou guarda é o vigia, que confere o
 * caminho e as mesmas regras de novo.
 */

/** `daily|weekly|kept/vendzen-AAAAMMDD-HHMMSS` (o mesmo check da tabela e do vigia). */
export const BACKUP_PATH_RE = /^(daily|weekly|kept)\/vendzen-(\d{8})-(\d{6})$/;

/** Rotação do backup.sh: os guardados ficam de fora. */
export const BACKUP_KEEP_DAILY = 7;
export const BACKUP_KEEP_WEEKLY = 4;
/** Pedido que o vigia não pegou nesse tempo expira (não age depois de surpresa). */
export const BACKUP_REQUEST_TTL_MINUTES = 15;
/** Quantos backups num pedido só (a tela manda um pedido por backup). */
export const BACKUP_MAX_PER_REQUEST = 50;
/** Abaixo desta fração livre, a tela avisa que o disco está acabando. */
export const DISK_LOW_FRACTION = 0.1;

export const BACKUP_KINDS = ["daily", "weekly", "kept"] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
export const BACKUP_KIND_LABELS: Record<BackupKind, string> = {
  daily: "Diário",
  weekly: "Semanal",
  kept: "Guardado",
};

export const BACKUP_REQUEST_KINDS = ["apagar", "guardar"] as const;
export type BackupRequestKind = (typeof BACKUP_REQUEST_KINDS)[number];

export const BACKUP_REQUEST_STATUSES = ["pendente", "rodando", "ok", "falhou", "expirado"] as const;
export type BackupRequestStatus = (typeof BACKUP_REQUEST_STATUSES)[number];
export const BACKUP_REQUEST_STATUS_LABELS: Record<BackupRequestStatus, string> = {
  pendente: "Na fila do vigia",
  rodando: "Rodando",
  ok: "Feito",
  falhou: "Falhou",
  expirado: "Expirou (o vigia não pegou a tempo)",
};
export const isOpenBackupStatus = (s: string) => s === "pendente" || s === "rodando";

export type BackupEntry = {
  path: string;
  kind: BackupKind;
  /** `AAAAMMDD-HHMMSS` (horário da VPS); a ordem alfabética é a cronológica. */
  stamp: string;
  /** Quando foi feito (ISO, com o fuso da VPS). */
  takenAt: string;
  sizeBytes: number;
  /** Quanto o disco ganha apagando só este (arquivos que ele não divide com outra cópia). */
  freesBytes: number;
  /** Tem o banco, os arquivos e a impressão da chave (o restore precisa de todos). */
  complete: boolean;
};

const KIND_ORDER: Record<BackupKind, number> = { kept: 0, daily: 1, weekly: 2 };
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

/** Data do nome (horário da VPS), quando o vigia não mandou `taken_at`. */
function stampToIso(stamp: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : "";
}

/** Lista gravada pelo vigia (jsonb) → tipo, tolerante a lixo, do mais novo para o mais velho. */
export function readBackups(raw: unknown): BackupEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BackupEntry[] = [];
  for (const b of raw) {
    if (!b || typeof b !== "object") continue;
    const r = b as Record<string, unknown>;
    const path = String(r.path ?? "");
    const m = BACKUP_PATH_RE.exec(path);
    if (!m || seen.has(path)) continue;
    seen.add(path);
    const stamp = `${m[2]}-${m[3]}`;
    const takenAt =
      typeof r.taken_at === "string" && !Number.isNaN(Date.parse(r.taken_at))
        ? r.taken_at
        : stampToIso(stamp);
    const sizeBytes = num(r.size_bytes);
    out.push({
      path,
      kind: m[1] as BackupKind,
      stamp,
      takenAt,
      sizeBytes,
      freesBytes: Math.min(num(r.frees_bytes), sizeBytes),
      complete: r.complete === true || r.complete === "true" || r.complete === "t",
    });
  }
  return out.sort((a, b) =>
    a.stamp === b.stamp ? KIND_ORDER[a.kind] - KIND_ORDER[b.kind] : a.stamp < b.stamp ? 1 : -1,
  );
}

/**
 * Os que nunca podem ser apagados: o mais novo (pode estar sendo feito agora) e o completo mais
 * novo (é o que salva a instalação se algo der errado). Lista na ordem de `readBackups`.
 */
export function protectedBackups(list: BackupEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  const newest = list[0];
  if (newest) out.set(newest.path, "O backup mais novo fica sempre.");
  const complete = list.find((b) => b.complete);
  if (complete && !out.has(complete.path))
    out.set(complete.path, "É o backup completo mais novo: ele fica sempre.");
  return out;
}

/** Outra cópia do mesmo backup (o semanal de domingo é o diário daquele dia, sem ocupar espaço a mais). */
export function backupTwins(entry: BackupEntry, list: BackupEntry[]): BackupEntry[] {
  return list.filter((b) => b.stamp === entry.stamp && b.path !== entry.path);
}

/** Por que não dá para fazer `kind` com este backup agora (texto para a tela), ou null. */
export function backupBlocked(
  kind: BackupRequestKind,
  path: string,
  list: BackupEntry[],
  openPaths: ReadonlySet<string> = new Set(),
): string | null {
  const entry = list.find((b) => b.path === path);
  if (!entry) return "Este backup não está mais na lista.";
  if (openPaths.has(path)) return "Já tem um pedido para este backup.";
  if (kind === "apagar") return protectedBackups(list).get(path) ?? null;
  if (entry.kind === "kept") return "Já está guardado.";
  if (!entry.complete) return "Backup incompleto: não vale guardar.";
  if (backupTwins(entry, list).some((t) => t.kind === "kept" || openPaths.has(t.path)))
    return "Este backup já está guardado (ou indo para lá).";
  return null;
}

/**
 * Quanto o disco ganha apagando estes backups juntos. Cópias do mesmo backup dividem os arquivos:
 * apagar todas libera o tamanho dele; apagar só uma libera só o que ela tem sozinha.
 */
export function selectionFreesBytes(paths: Iterable<string>, list: BackupEntry[]): number {
  const chosen = new Set(paths);
  let total = 0;
  for (const stamp of new Set(list.filter((b) => chosen.has(b.path)).map((b) => b.stamp))) {
    const copies = list.filter((b) => b.stamp === stamp);
    const picked = copies.filter((b) => chosen.has(b.path));
    total +=
      picked.length === copies.length
        ? Math.max(...copies.map((b) => b.sizeBytes))
        : picked.reduce((s, b) => s + b.freesBytes, 0);
  }
  return total;
}

/** O que dá para pedir: confere cada caminho e devolve o primeiro erro (a action sempre revalida). */
export function backupRequestProblem(
  kind: BackupRequestKind,
  paths: string[],
  list: BackupEntry[],
  openPaths: ReadonlySet<string> = new Set(),
): string | null {
  if (paths.length === 0) return "Escolha pelo menos um backup.";
  if (paths.length > BACKUP_MAX_PER_REQUEST)
    return `No máximo ${BACKUP_MAX_PER_REQUEST} backups de uma vez.`;
  if (new Set(paths).size !== paths.length) return "Backup repetido na lista.";
  for (const p of paths) {
    if (!BACKUP_PATH_RE.test(p)) return "Backup inválido.";
    const why = backupBlocked(kind, p, list, openPaths);
    if (why) return `${backupLabel(p, list)}: ${why}`;
  }
  return null;
}

/** "Diário de 03/12 03:30" (horário da VPS, como está no nome). */
export function backupLabel(path: string, list: BackupEntry[] = []): string {
  const m = BACKUP_PATH_RE.exec(path);
  if (!m) return path;
  const kind = (list.find((b) => b.path === path)?.kind ?? m[1]) as BackupKind;
  const d = m[2]!;
  const t = m[3]!;
  return `${BACKUP_KIND_LABELS[kind]} de ${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)} ${t.slice(0, 2)}:${t.slice(2, 4)}`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;
/** 1536 → "1,5 KB" (base 1024, como o painel da VPS). */
export function formatBytes(value: number | string | null | undefined): string {
  const n = num(value);
  let i = 0;
  let v = n;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(v)} ${BYTE_UNITS[i]}`;
}

export type DiskInput = {
  disk_total_bytes: number | string | null;
  disk_free_bytes: number | string | null;
};
/** Disco acabando (menos de 10% livre)? `null` = sem medida. */
export function diskLow(d: DiskInput): boolean | null {
  const total = num(d.disk_total_bytes);
  if (!total || d.disk_free_bytes === null) return null;
  return num(d.disk_free_bytes) / total < DISK_LOW_FRACTION;
}
