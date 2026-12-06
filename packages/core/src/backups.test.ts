import { describe, expect, it } from "vitest";
import {
  backupBlocked,
  backupLabel,
  backupRequestProblem,
  diskLow,
  formatBytes,
  protectedBackups,
  readBackups,
  selectionFreesBytes,
} from "./backups";

const GB = 1024 ** 3;
// Domingo 06/12: diário + semanal (mesma cópia). Um guardado antigo. Um incompleto mais novo (sendo feito).
const RAW = [
  {
    path: "daily/vendzen-20261204-033000",
    size_bytes: 2 * GB,
    frees_bytes: 2 * GB,
    complete: true,
    taken_at: "2026-12-04T03:30:00-03:00",
  },
  { path: "weekly/vendzen-20261206-033000", size_bytes: 3 * GB, frees_bytes: 0, complete: true },
  { path: "daily/vendzen-20261206-033000", size_bytes: 3 * GB, frees_bytes: 0, complete: true },
  {
    path: "kept/vendzen-20261101-033000",
    size_bytes: String(1 * GB),
    frees_bytes: String(1 * GB),
    complete: "t",
  },
  { path: "daily/vendzen-20261207-033000", size_bytes: 100, frees_bytes: 100, complete: false },
  { path: "../etc/passwd", size_bytes: 1, frees_bytes: 1, complete: true },
  { path: "daily/vendzen-20261204-033000", size_bytes: 9, frees_bytes: 9, complete: true },
  "lixo",
];
const list = readBackups(RAW);
const paths = (xs: { path: string }[]) => xs.map((b) => b.path);

describe("readBackups (Fase 9b)", () => {
  it("só caminhos válidos, sem repetidos, do mais novo para o mais velho", () => {
    expect(paths(list)).toEqual([
      "daily/vendzen-20261207-033000",
      "daily/vendzen-20261206-033000",
      "weekly/vendzen-20261206-033000",
      "daily/vendzen-20261204-033000",
      "kept/vendzen-20261101-033000",
    ]);
    expect(list[3]).toMatchObject({
      kind: "daily",
      stamp: "20261204-033000",
      sizeBytes: 2 * GB,
      complete: true,
      takenAt: "2026-12-04T03:30:00-03:00",
    });
    expect(list[4]).toMatchObject({
      kind: "kept",
      sizeBytes: GB,
      complete: true,
      takenAt: "2026-11-01T03:30:00Z",
    });
    expect(readBackups(null)).toEqual([]);
  });
});

describe("protegidos e bloqueios", () => {
  it("o mais novo e o completo mais novo nunca são apagados", () => {
    expect([...protectedBackups(list).keys()]).toEqual([
      "daily/vendzen-20261207-033000",
      "daily/vendzen-20261206-033000",
    ]);
    expect(backupBlocked("apagar", "daily/vendzen-20261207-033000", list)).toBe(
      "O backup mais novo fica sempre.",
    );
    expect(backupBlocked("apagar", "daily/vendzen-20261206-033000", list)).toMatch(
      /completo mais novo/,
    );
    expect(backupBlocked("apagar", "weekly/vendzen-20261206-033000", list)).toBeNull();
    expect(backupBlocked("apagar", "kept/vendzen-20261101-033000", list)).toBeNull();
  });

  it("guardar: não o incompleto, não o já guardado, não a segunda cópia", () => {
    expect(backupBlocked("guardar", "daily/vendzen-20261207-033000", list)).toMatch(/incompleto/);
    expect(backupBlocked("guardar", "kept/vendzen-20261101-033000", list)).toBe(
      "Já está guardado.",
    );
    expect(backupBlocked("guardar", "daily/vendzen-20261206-033000", list)).toBeNull();
    const open = new Set(["daily/vendzen-20261206-033000"]);
    expect(backupBlocked("guardar", "weekly/vendzen-20261206-033000", list, open)).toMatch(
      /já está guardado/,
    );
    expect(backupBlocked("apagar", "daily/vendzen-20261206-033000", list, open)).toBe(
      "Já tem um pedido para este backup.",
    );
    expect(backupBlocked("apagar", "daily/vendzen-20991231-000000", list)).toMatch(/não está mais/);
  });

  it("pedido: confere todos e diz qual backup travou", () => {
    expect(backupRequestProblem("apagar", [], list)).toMatch(/pelo menos um/);
    expect(backupRequestProblem("apagar", ["daily/../x"], list)).toBe("Backup inválido.");
    expect(
      backupRequestProblem(
        "apagar",
        ["kept/vendzen-20261101-033000", "kept/vendzen-20261101-033000"],
        list,
      ),
    ).toMatch(/repetido/);
    expect(
      backupRequestProblem(
        "apagar",
        ["kept/vendzen-20261101-033000", "daily/vendzen-20261207-033000"],
        list,
      ),
    ).toBe("Diário de 07/12/2026 03:30: O backup mais novo fica sempre.");
    expect(
      backupRequestProblem(
        "apagar",
        ["kept/vendzen-20261101-033000", "weekly/vendzen-20261206-033000"],
        list,
      ),
    ).toBeNull();
  });
});

describe("espaço", () => {
  it("cópias dividem arquivos: apagar uma não libera nada, apagar todas libera o tamanho", () => {
    expect(selectionFreesBytes(["weekly/vendzen-20261206-033000"], list)).toBe(0);
    expect(
      selectionFreesBytes(
        ["weekly/vendzen-20261206-033000", "daily/vendzen-20261206-033000"],
        list,
      ),
    ).toBe(3 * GB);
    expect(
      selectionFreesBytes(["kept/vendzen-20261101-033000", "daily/vendzen-20261204-033000"], list),
    ).toBe(3 * GB);
  });

  it("formatBytes e disco acabando", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(String(3 * GB))).toBe("3 GB");
    expect(formatBytes(150 * GB)).toBe("150 GB");
    expect(diskLow({ disk_total_bytes: 100, disk_free_bytes: 9 })).toBe(true);
    expect(diskLow({ disk_total_bytes: "100", disk_free_bytes: "50" })).toBe(false);
    expect(diskLow({ disk_total_bytes: null, disk_free_bytes: null })).toBeNull();
  });

  it("backupLabel", () => {
    expect(backupLabel("weekly/vendzen-20261206-033000")).toBe("Semanal de 06/12/2026 03:30");
    expect(backupLabel("x")).toBe("x");
  });
});
